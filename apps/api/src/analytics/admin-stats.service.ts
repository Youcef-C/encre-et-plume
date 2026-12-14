import { Injectable } from '@nestjs/common';
import type { AdminStats, AdminStatsDay } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';

const DAY_MS = 86_400_000;
const SERIES_DAYS = 30;
const CACHE_TTL_S = 60;
const METRICS = ['visits', 'uniques', 'reads', 'signups'] as const;

/**
 * AD-7: read-only aggregates over existing tables and the F-23 `DailyStat` rollup (no second pipeline).
 * ponytail: 60 s fail-open cache, the same `cached()` copy as HomeService; hoist it onto RedisService when migrating the copies.
 */
@Injectable()
export class AdminStatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async stats(): Promise<AdminStats> {
    const key = 'admin:stats';
    const hit = await this.redis.get(key);
    if (hit) return JSON.parse(hit) as AdminStats;
    const value = await this.compute();
    await this.redis.set(key, JSON.stringify(value), 'EX', CACHE_TTL_S);
    return value;
  }

  async compute(now = new Date()): Promise<AdminStats> {
    const alive = { deletedAt: null };
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const from = new Date(today.getTime() - SERIES_DAYS * DAY_MS);
    const publicWork = { work: PUBLIC_CONTENT };
    const [users, works, readSum, contestsActive, openReports, resolvedReports, contributors, creators, publishedAuthors, topWorks, rows] =
      await Promise.all([
        this.prisma.account.count({ where: alive }),
        this.prisma.work.count({ where: PUBLIC_CONTENT }),
        this.prisma.work.aggregate({ where: PUBLIC_CONTENT, _sum: { readCount: true } }),
        this.prisma.contest.count({ where: { active: true, OR: [{ endsAt: null }, { endsAt: { gt: now } }] } }),
        this.prisma.report.count({ where: { status: { in: ['queued', 'reviewing'] } } }),
        this.prisma.report.count({ where: { status: { in: ['resolved', 'dismissed'] } } }),
        this.prisma.account.count({ where: { ...alive, OR: [{ comments: { some: { status: 'visible' } } }, { reviews: { some: { status: 'visible' } } }] } }),
        this.prisma.account.count({ where: { ...alive, OR: [{ workCredits: { some: publicWork } }, { illustrations: { some: PUBLIC_CONTENT } }] } }),
        this.prisma.account.count({ where: { ...alive, workCredits: { some: publicWork } } }),
        this.prisma.work.findMany({
          where: PUBLIC_CONTENT,
          orderBy: [{ readCount: 'desc' }, { id: 'asc' }],
          take: 5,
          select: { id: true, slug: true, title: true, readCount: true, likeCount: true },
        }),
        this.prisma.dailyStat.findMany({ where: { dim: '', metric: { in: [...METRICS] }, day: { gte: from, lt: today } } }),
      ]);

    const byDay = new Map<string, AdminStatsDay>();
    for (let i = 0; i < SERIES_DAYS; i++) {
      const day = new Date(from.getTime() + i * DAY_MS).toISOString().slice(0, 10);
      byDay.set(day, { day, visits: 0, uniques: 0, reads: 0, signups: 0 });
    }
    for (const r of rows) {
      const d = byDay.get(r.day.toISOString().slice(0, 10));
      if (d) d[r.metric as (typeof METRICS)[number]] = r.value;
    }
    const series = [...byDay.values()];
    const uniques = series.reduce((n, d) => n + d.uniques, 0);
    const signups = series.reduce((n, d) => n + d.signups, 0);

    return {
      users,
      works,
      reads: readSum._sum.readCount ?? 0,
      contestsActive,
      reports: { open: openReports, resolved: resolvedReports },
      funnel: { registered: users, contributors, creators, publishedAuthors },
      topWorks,
      series,
      signupConversion: uniques ? Math.round((signups / uniques) * 1000) / 10 : null,
      generatedAt: now.toISOString(),
    };
  }
}
