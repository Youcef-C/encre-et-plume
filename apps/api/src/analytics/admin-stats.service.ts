import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { addDays, type AdminStats, type AdminStatsDay, type AdminStatsPublications, type TrendPeriod } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { PUBLIC_CONTENT, publicContentSql } from '../moderation/visibility';

const DAY_MS = 86_400_000;
const CACHE_TTL_S = 60;
const METRICS = ['visits', 'uniques', 'reads', 'signups'] as const;
const TOP_GENRES = 8;
const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * AD-7: read-only aggregates over existing tables and the F-23 `DailyStat` rollup (no second pipeline).
 * Task 36: everything dated follows the page's period (series, publications, genres read, and the funnel as the cohort of
 * accounts opened in it); the headline counts and the most read works are lifetime figures with no date to cut on.
 * ponytail: 60 s fail-open cache, the same `cached()` copy as HomeService; hoist it onto RedisService when migrating the copies.
 */
@Injectable()
export class AdminStatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async stats(period: TrendPeriod): Promise<AdminStats> {
    const key = `admin:stats:${period.from}:${period.to}`;
    const hit = await this.redis.get(key);
    if (hit) return JSON.parse(hit) as AdminStats;
    const value = await this.compute(period);
    await this.redis.set(key, JSON.stringify(value), 'EX', CACHE_TTL_S);
    return value;
  }

  async compute(period: TrendPeriod, now = new Date()): Promise<AdminStats> {
    const alive = { deletedAt: null };
    // `today` = the end of the period, exclusive (the variable keeps its old name: before Task 36 it was always today).
    const from = new Date(`${period.from}T00:00:00Z`);
    const today = new Date(`${addDays(period.to, 1)}T00:00:00Z`);
    const opened = { ...alive, createdAt: { gte: from, lt: today } };
    const publicWork = { work: PUBLIC_CONTENT };
    const [users, works, readSum, contestsActive, openReports, resolvedReports, registered, contributors, creators, publishedAuthors, topWorks, rows, genres, published] =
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
        this.prisma.work.findMany({
          where: PUBLIC_CONTENT,
          orderBy: [{ readCount: 'desc' }, { id: 'asc' }],
          take: 5,
          select: { id: true, slug: true, title: true, readCount: true, likeCount: true, favoriteCount: true, reviewCount: true },
        }),
        this.prisma.dailyStat.findMany({ where: { dim: '', metric: { in: [...METRICS] }, day: { gte: from, lt: today } } }),
        // Top genres over the same window: the F-23 rollup's per-work reads (a range on the DailyStat key), by genre.
        this.prisma.$queryRaw<{ genre: string; works: number; reads: number }[]>(Prisma.sql`
          SELECT w."genre", COUNT(*)::int AS works, SUM(s.reads)::int AS reads
          FROM (SELECT ds."dim", SUM(ds."value") AS reads FROM "DailyStat" ds
                WHERE ds."day" >= ${from} AND ds."day" < ${today} AND ds."metric" = 'reads' AND ds."dim" <> '' GROUP BY ds."dim") s
          JOIN "Work" w ON w."id"::text = s."dim"
          WHERE ${publicContentSql('w')}
          GROUP BY w."genre" ORDER BY reads DESC, w."genre" LIMIT ${TOP_GENRES}`),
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

    // Comments on the top works (bounded: 5 works and their chapters), for the interaction rate.
    const ids = topWorks.map((w) => w.id);
    const chapters = ids.length ? await this.prisma.chapter.findMany({ where: { workId: { in: ids } }, select: { id: true, workId: true } }) : [];
    const workOf = new Map(chapters.map((c) => [c.id, c.workId]));
    const commentRows = ids.length
      ? await this.prisma.comment.groupBy({
          by: ['targetId'],
          where: { status: 'visible', OR: [{ targetType: 'work', targetId: { in: ids } }, { targetType: 'chapter', targetId: { in: chapters.map((c) => c.id) } }] },
          _count: { _all: true },
        })
      : [];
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
      topWorks: topWorks.map((w) => {
        const c = comments.get(w.id) ?? 0;
        return { ...w, comments: c, interactionRate: w.readCount ? round1(((w.likeCount + w.favoriteCount + w.reviewCount + c) / w.readCount) * 100) : null };
      }),
      topGenres: genres,
      publications: [...pubs.values()],
      series,
      signupConversion: uniques ? Math.round((signups / uniques) * 1000) / 10 : null,
      generatedAt: now.toISOString(),
    };
  }
}
