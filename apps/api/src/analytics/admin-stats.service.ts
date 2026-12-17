import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { addDays, type AdminStats, type AdminStatsDay, type AdminStatsPublications } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { PUBLIC_CONTENT, publicContentSql } from '../moderation/visibility';
import { TrendsService } from '../editeur/trends.service';
import { trendsKey, type TrendsQuery } from '../editeur/trends-query';

const DAY_MS = 86_400_000;
const CACHE_TTL_S = 60;
/** Only the audience metrics: reads come from the trends' per-work series (one source for « lectures » on the page). */
const METRICS = ['visits', 'uniques', 'signups'] as const;
const TOP_GENRES = 8;
const TOP_WORKS = 5;
const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * AD-7: read-only aggregates over existing tables and the F-23 `DailyStat` rollup (no second pipeline).
 * Task 36: everything dated follows the page's period (audience, publications, genres and works read with their
 * interactions, and the funnel as the cohort of accounts opened in it); only the headline counts are lifetime or current
 * states. Every « lectures » figure (per day, by genre, by work) is TrendsService's per-work series with its gates and the
 * « Genre » / « Format » filters, so the admin page never shows two different read counts for one period.
 * ponytail: 60 s fail-open cache, the same `cached()` copy as HomeService; hoist it onto RedisService when migrating the copies.
 */
@Injectable()
export class AdminStatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly trends: TrendsService,
  ) {}

  /** Keyed by the normalised query; nothing here depends on who asks (admins only, no viewer-filtered list). */
  async stats(q: TrendsQuery): Promise<AdminStats> {
    const key = `admin:stats:${trendsKey(q)}`;
    const hit = await this.redis.get(key);
    if (hit) return JSON.parse(hit) as AdminStats;
    const value = await this.compute(q);
    await this.redis.set(key, JSON.stringify(value), 'EX', CACHE_TTL_S);
    return value;
  }

  async compute(q: TrendsQuery, now = new Date()): Promise<AdminStats> {
    const { period } = q;
    const alive = { deletedAt: null };
    // `today` = the end of the period, exclusive (the variable keeps its old name: before Task 36 it was always today).
    const from = new Date(`${period.from}T00:00:00Z`);
    const today = new Date(`${addDays(period.to, 1)}T00:00:00Z`);
    const inPeriod = { gte: from, lt: today };
    const opened = { ...alive, createdAt: inPeriod };
    const publicWork = { work: PUBLIC_CONTENT };
    const [users, works, readSum, contestsActive, openReports, resolvedReports, registered, contributors, creators, publishedAuthors, rows, daily, mostRead, published] =
      await Promise.all([
        this.prisma.account.count({ where: alive }),
        this.prisma.work.count({ where: PUBLIC_CONTENT }),
        this.prisma.work.aggregate({ where: PUBLIC_CONTENT, _sum: { readCount: true } }),
        this.prisma.contest.count({ where: { active: true, OR: [{ endsAt: null }, { endsAt: { gt: now } }] } }),
        this.prisma.report.count({ where: { status: { in: ['queued', 'reviewing'] } } }),
        this.prisma.report.count({ where: { status: { in: ['resolved', 'dismissed'] } } }),
        this.prisma.account.count({ where: opened }),
        this.prisma.account.count({ where: { ...opened, OR: [{ comments: { some: { status: 'visible' } } }, { reviews: { some: { status: 'visible' } } }] } }),
        this.prisma.account.count({ where: { ...opened, OR: [{ workCredits: { some: publicWork } }, { illustrations: { some: PUBLIC_CONTENT } }] } }),
        this.prisma.account.count({ where: { ...opened, workCredits: { some: publicWork } } }),
        this.prisma.dailyStat.findMany({ where: { dim: '', metric: { in: [...METRICS] }, day: inPeriod } }),
        this.trends.daily(q),
        this.trends.mostRead(q, TOP_GENRES, TOP_WORKS),
        // Publications per day and type over the window: each branch is range-bounded on its indexed date.
        this.prisma.$queryRaw<{ day: string; kind: keyof Omit<AdminStatsPublications, 'day'>; n: number }[]>(Prisma.sql`
          SELECT to_char(date_trunc('day', w."publishedAt"), 'YYYY-MM-DD') AS day, 'works' AS kind, COUNT(*)::int AS n
            FROM "Work" w WHERE w."publishedAt" >= ${from} AND w."publishedAt" < ${today} AND ${publicContentSql('w')} GROUP BY 1
          UNION ALL
          SELECT to_char(date_trunc('day', c."publishAt"), 'YYYY-MM-DD'), 'chapters', COUNT(*)::int
            FROM "Chapter" c JOIN "Work" w ON w.id = c."workId"
            WHERE c.status = 'published' AND c."publishAt" >= ${from} AND c."publishAt" < ${today} AND ${publicContentSql('w')} GROUP BY 1
          UNION ALL
          SELECT to_char(date_trunc('day', i."publishedAt"), 'YYYY-MM-DD'), 'illustrations', COUNT(*)::int
            FROM "Illustration" i WHERE i."publishedAt" >= ${from} AND i."publishedAt" < ${today} AND ${publicContentSql('i')} GROUP BY 1`),
      ]);

    // The most read works' interactions inside the period (bounded: 5 works and their chapters): likes (Favorite), saves
    // (WatchlistItem), counted reviews and visible comments on the work and its chapters, for the interaction rate.
    const ids = mostRead.works.map((w) => w.id);
    const [likeRows, saveRows, reviewRows, chapters] = await Promise.all([
      this.prisma.favorite.groupBy({ by: ['workId'], where: { workId: { in: ids }, createdAt: inPeriod }, _count: { _all: true } }),
      this.prisma.watchlistItem.groupBy({ by: ['workId'], where: { workId: { in: ids }, createdAt: inPeriod }, _count: { _all: true } }),
      this.prisma.review.groupBy({
        by: ['workId'],
        where: { workId: { in: ids }, status: 'visible', createdAt: inPeriod, OR: [{ authorId: null }, { author: { deletedAt: null } }] },
        _count: { _all: true },
      }),
      this.prisma.chapter.findMany({ where: { workId: { in: ids } }, select: { id: true, workId: true } }),
    ]);
    const byWork = (r: { workId: string; _count: { _all: number } }[]) => new Map(r.map((x) => [x.workId, x._count._all]));
    const [likes, saves, reviews] = [byWork(likeRows), byWork(saveRows), byWork(reviewRows)];
    const workOf = new Map(chapters.map((c) => [c.id, c.workId]));
    const commentRows = await this.prisma.comment.groupBy({
      by: ['targetId'],
      where: { status: 'visible', createdAt: inPeriod, OR: [{ targetType: 'work', targetId: { in: ids } }, { targetType: 'chapter', targetId: { in: chapters.map((c) => c.id) } }] },
      _count: { _all: true },
    });
    const comments = new Map<string, number>();
    for (const r of commentRows) {
      const w = workOf.get(r.targetId) ?? r.targetId;
      comments.set(w, (comments.get(w) ?? 0) + r._count._all);
    }

    const byDay = new Map<string, AdminStatsDay>();
    const pubs = new Map<string, AdminStatsPublications>();
    for (let i = 0; i < period.days; i++) {
      const day = new Date(from.getTime() + i * DAY_MS).toISOString().slice(0, 10);
      byDay.set(day, { day, visits: 0, uniques: 0, reads: 0, signups: 0 });
      pubs.set(day, { day, works: 0, chapters: 0, illustrations: 0 });
    }
    for (const r of published) {
      const d = pubs.get(r.day);
      if (d) d[r.kind] = r.n;
    }
    for (const r of rows) {
      const d = byDay.get(r.day.toISOString().slice(0, 10));
      if (d) d[r.metric as (typeof METRICS)[number]] = r.value;
    }
    for (const r of daily) {
      const d = byDay.get(r.day);
      if (d) d.reads = r.reads;
    }
    const series = [...byDay.values()];
    const uniques = series.reduce((n, d) => n + d.uniques, 0);
    const signups = series.reduce((n, d) => n + d.signups, 0);

    return {
      period,
      users,
      works,
      reads: readSum._sum.readCount ?? 0,
      contestsActive,
      reports: { open: openReports, resolved: resolvedReports },
      funnel: { registered, contributors, creators, publishedAuthors },
      topWorks: mostRead.works.map((w) => {
        const [l, f, r, c] = [likes.get(w.id) ?? 0, saves.get(w.id) ?? 0, reviews.get(w.id) ?? 0, comments.get(w.id) ?? 0];
        return { id: w.id, slug: w.slug, title: w.title, readCount: w.reads, likeCount: l, favoriteCount: f, reviewCount: r, comments: c, interactionRate: w.reads ? round1(((l + f + r + c) / w.reads) * 100) : null };
      }),
      topGenres: mostRead.genres,
      publications: [...pubs.values()],
      series,
      signupConversion: uniques ? Math.round((signups / uniques) * 1000) / 10 : null,
      generatedAt: now.toISOString(),
    };
  }
}
