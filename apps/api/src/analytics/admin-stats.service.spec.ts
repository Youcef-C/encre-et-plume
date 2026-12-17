import { AdminStatsService } from './admin-stats.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';
import { parseTrendsQuery, trendsKey } from '../editeur/trends-query';

const now = new Date('2026-12-14T10:00:00Z');
const q30 = parseTrendsQuery({}, now); // 2026-11-14 to 2026-12-13
const window30 = { gte: new Date('2026-11-14T00:00:00Z'), lt: new Date('2026-12-14T00:00:00Z') };

function make() {
  const prisma = {
    account: { count: jest.fn().mockResolvedValue(7) },
    work: {
      count: jest.fn().mockResolvedValue(3),
      aggregate: jest.fn().mockResolvedValue({ _sum: { readCount: null } }),
    },
    chapter: { findMany: jest.fn().mockResolvedValue([]) },
    comment: { groupBy: jest.fn().mockResolvedValue([]) },
    favorite: { groupBy: jest.fn().mockResolvedValue([]) },
    watchlistItem: { groupBy: jest.fn().mockResolvedValue([]) },
    review: { groupBy: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue([]),
    contest: { count: jest.fn().mockResolvedValue(2) },
    report: { count: jest.fn().mockResolvedValueOnce(4).mockResolvedValueOnce(9) },
    dailyStat: {
      findMany: jest.fn().mockResolvedValue([
        { day: new Date('2026-12-13T00:00:00Z'), metric: 'uniques', value: 200 },
        { day: new Date('2026-12-13T00:00:00Z'), metric: 'signups', value: 5 },
      ]),
    },
  };
  const trends = {
    daily: jest.fn().mockResolvedValue([{ day: '2026-12-13', reads: 42, previous: 1 }]),
    mostRead: jest.fn().mockResolvedValue({ genres: [], works: [] }),
  };
  const redis = { get: jest.fn().mockResolvedValue(null), set: jest.fn().mockResolvedValue(undefined) };
  return { prisma, redis, trends, svc: new AdminStatsService(prisma as never, redis as never, trends as never) };
}

describe('AdminStatsService', () => {
  it('counts public works through the moderation visibility rule; « Lectures depuis le lancement » sums only those', async () => {
    const { svc, prisma } = make();
    const s = await svc.compute(q30, now);
    expect(prisma.work.count).toHaveBeenCalledWith({ where: PUBLIC_CONTENT });
    expect(prisma.work.aggregate).toHaveBeenCalledWith(expect.objectContaining({ where: PUBLIC_CONTENT }));
    expect(s).toMatchObject({ users: 7, works: 3, reads: 0, contestsActive: 2, reports: { open: 4, resolved: 9 } });
  });

  it('only counts active, unexpired contests and non-deleted accounts', async () => {
    const { svc, prisma } = make();
    await svc.compute(q30, now);
    expect(prisma.contest.count).toHaveBeenCalledWith({ where: { active: true, OR: [{ endsAt: null }, { endsAt: { gt: now } }] } });
    expect(prisma.account.count.mock.calls.every(([a]) => a.where.deletedAt === null)).toBe(true);
  });

  it('returns three funnel figures, a dense series of the period and the signup conversion', async () => {
    const { svc } = make();
    const s = await svc.compute(q30, now);
    expect(s.period).toEqual(q30.period);
    expect(s.funnel).toEqual({ registered: 7, contributors: 7, creators: 7, publishedAuthors: 7 });
    expect(s.series).toHaveLength(30);
    expect(s.series[0].day).toBe('2026-11-14');
    expect(s.series[29]).toEqual({ day: '2026-12-13', visits: 0, uniques: 200, reads: 42, signups: 5 });
    expect(s.signupConversion).toBe(2.5);
  });

  it('Task 36 fix: one source for « lectures »: reads per day are the trends series (same gates and filters), never the platform reads row', async () => {
    const { svc, prisma, trends } = make();
    const q = parseTrendsQuery({ genre: 'seinen', format: 'manga' }, now);
    await svc.compute(q, now);
    expect(trends.daily).toHaveBeenCalledWith(q);
    expect(trends.mostRead).toHaveBeenCalledWith(q, 8, 5);
    expect(prisma.dailyStat.findMany).toHaveBeenCalledWith({ where: { dim: '', metric: { in: ['visits', 'uniques', 'signups'] }, day: window30 } });
  });

  it('uses three different predicates for the funnel, on the accounts opened in the period', async () => {
    const { svc, prisma } = make();
    await svc.compute(q30, now);
    const pw = { work: PUBLIC_CONTENT };
    const opened = { deletedAt: null, createdAt: window30 };
    const calls = prisma.account.count.mock.calls;
    expect(calls[0][0]).toEqual({ where: { deletedAt: null } }); // « Comptes »: every account, to this day
    expect(calls[1][0]).toEqual({ where: opened });
    expect(calls[2][0]).toEqual({ where: { ...opened, OR: [{ comments: { some: { status: 'visible' } } }, { reviews: { some: { status: 'visible' } } }] } });
    expect(calls[3][0]).toEqual({ where: { ...opened, OR: [{ workCredits: { some: pw } }, { illustrations: { some: PUBLIC_CONTENT } }] } });
    expect(calls[4][0]).toEqual({ where: { ...opened, workCredits: { some: pw } } });
  });

  it('a custom period bounds the series, the publications and the funnel', async () => {
    const { svc, prisma } = make();
    const q = parseTrendsQuery({ from: '2026-12-01', to: '2026-12-13' }, now);
    const s = await svc.compute(q, now);
    expect(s.series).toHaveLength(13);
    expect(s.series[0].day).toBe('2026-12-01');
    expect(s.publications).toHaveLength(13);
    const window = { gte: new Date('2026-12-01T00:00:00Z'), lt: new Date('2026-12-14T00:00:00Z') };
    expect(prisma.dailyStat.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ day: window }) }));
    for (const [sql] of prisma.$queryRaw.mock.calls) expect(sql.values).toEqual(expect.arrayContaining([window.gte, window.lt]));
    expect(prisma.account.count.mock.calls[1][0]).toEqual({ where: { deletedAt: null, createdAt: window } });
  });

  it('serves the cache for a minute per normalised query (period and filters) and fails open', async () => {
    const { svc, redis, prisma } = make();
    const q = parseTrendsQuery({ window: '7', genre: 'josei' }, now);
    await svc.stats(q);
    expect(redis.set).toHaveBeenCalledWith(`admin:stats:${trendsKey(q)}`, expect.any(String), 'EX', 60);
    redis.get.mockResolvedValue(JSON.stringify({ users: 1 }));
    prisma.account.count.mockClear();
    expect(await svc.stats(q)).toEqual({ users: 1 });
    expect(prisma.account.count).not.toHaveBeenCalled();
  });

  it('has no conversion without visitors', async () => {
    const { svc, prisma } = make();
    prisma.dailyStat.findMany.mockResolvedValue([]);
    expect((await svc.compute(q30, now)).signupConversion).toBeNull();
  });

  // ── 2026-08-05 addendum, Task 36 fix: over the period ──
  it('top genres: the trends series ranked by genre over the period', async () => {
    const { svc, trends } = make();
    trends.mostRead.mockResolvedValue({ genres: [{ genre: 'Seinen', works: 4, reads: 900 }, { genre: 'Josei', works: 2, reads: 12 }], works: [] });
    expect((await svc.compute(q30, now)).topGenres).toEqual([{ genre: 'Seinen', works: 4, reads: 900 }, { genre: 'Josei', works: 2, reads: 12 }]);
  });

  it('most read works: the period reads, likes, saves, reviews and comments made inside the period, and the interaction rate on them', async () => {
    const { svc, prisma, trends } = make();
    trends.mostRead.mockResolvedValue({ genres: [], works: [{ id: 'w1', slug: 'a', title: 'A', reads: 200 }, { id: 'w2', slug: 'b', title: 'B', reads: 0 }] });
    prisma.favorite.groupBy.mockResolvedValue([{ workId: 'w1', _count: { _all: 10 } }, { workId: 'w2', _count: { _all: 1 } }]);
    prisma.watchlistItem.groupBy.mockResolvedValue([{ workId: 'w1', _count: { _all: 5 } }]);
    prisma.review.groupBy.mockResolvedValue([{ workId: 'w1', _count: { _all: 3 } }]);
    prisma.chapter.findMany.mockResolvedValue([{ id: 'c1', workId: 'w1' }]);
    prisma.comment.groupBy.mockResolvedValue([{ targetId: 'w1', _count: { _all: 2 } }, { targetId: 'c1', _count: { _all: 4 } }]);
    const s = await svc.compute(q30, now);
    const ids = { in: ['w1', 'w2'] };
    expect(prisma.favorite.groupBy).toHaveBeenCalledWith({ by: ['workId'], where: { workId: ids, createdAt: window30 }, _count: { _all: true } });
    expect(prisma.watchlistItem.groupBy).toHaveBeenCalledWith({ by: ['workId'], where: { workId: ids, createdAt: window30 }, _count: { _all: true } });
    expect(prisma.review.groupBy).toHaveBeenCalledWith({
      by: ['workId'],
      where: { workId: ids, status: 'visible', createdAt: window30, OR: [{ authorId: null }, { author: { deletedAt: null } }] },
      _count: { _all: true },
    });
    expect(prisma.comment.groupBy).toHaveBeenCalledWith({
      by: ['targetId'],
      where: { status: 'visible', createdAt: window30, OR: [{ targetType: 'work', targetId: ids }, { targetType: 'chapter', targetId: { in: ['c1'] } }] },
      _count: { _all: true },
    });
    // (10 + 5 + 3 + 6) / 200 = 12 %; no read in the period, no rate.
    expect(s.topWorks).toEqual([
      { id: 'w1', slug: 'a', title: 'A', readCount: 200, likeCount: 10, favoriteCount: 5, reviewCount: 3, comments: 6, interactionRate: 12 },
      { id: 'w2', slug: 'b', title: 'B', readCount: 0, likeCount: 1, favoriteCount: 0, reviewCount: 0, comments: 0, interactionRate: null },
    ]);
  });

  it('publications per day and per type over the period, dense, from one bounded raw query', async () => {
    const { svc, prisma } = make();
    prisma.$queryRaw.mockResolvedValueOnce([
      { day: '2026-12-13', kind: 'chapters', n: 3 },
      { day: '2026-12-13', kind: 'works', n: 1 },
      { day: '2026-11-14', kind: 'illustrations', n: 2 },
    ]);
    const s = await svc.compute(q30, now);
    expect(s.publications).toHaveLength(30);
    expect(s.publications[0]).toEqual({ day: '2026-11-14', works: 0, chapters: 0, illustrations: 2 });
    expect(s.publications[29]).toEqual({ day: '2026-12-13', works: 1, chapters: 3, illustrations: 0 });
    const sql = prisma.$queryRaw.mock.calls[0][0].sql as string;
    expect(sql).toContain('"Chapter"');
    expect(sql).toContain(`"moderationStatus" = 'visible'`);
  });
});
