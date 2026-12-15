import { AdminStatsService } from './admin-stats.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';

function make() {
  const prisma = {
    account: { count: jest.fn().mockResolvedValue(7) },
    work: {
      count: jest.fn().mockResolvedValue(3),
      aggregate: jest.fn().mockResolvedValue({ _sum: { readCount: null } }),
      findMany: jest.fn().mockResolvedValue([]),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    chapter: { findMany: jest.fn().mockResolvedValue([]) },
    comment: { groupBy: jest.fn().mockResolvedValue([]) },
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
  const redis = { get: jest.fn().mockResolvedValue(null), set: jest.fn().mockResolvedValue(undefined) };
  return { prisma, redis, svc: new AdminStatsService(prisma as never, redis as never) };
}

describe('AdminStatsService', () => {
  const now = new Date('2026-12-14T10:00:00Z');

  it('counts public works through the moderation visibility rule and sums only those reads', async () => {
    const { svc, prisma } = make();
    const s = await svc.compute(now);
    expect(prisma.work.count).toHaveBeenCalledWith({ where: PUBLIC_CONTENT });
    expect(prisma.work.aggregate).toHaveBeenCalledWith(expect.objectContaining({ where: PUBLIC_CONTENT }));
    expect(prisma.work.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: PUBLIC_CONTENT }));
    expect(s).toMatchObject({ users: 7, works: 3, reads: 0, contestsActive: 2, reports: { open: 4, resolved: 9 } });
  });

  it('only counts active, unexpired contests and non-deleted accounts', async () => {
    const { svc, prisma } = make();
    await svc.compute(now);
    expect(prisma.contest.count).toHaveBeenCalledWith({ where: { active: true, OR: [{ endsAt: null }, { endsAt: { gt: now } }] } });
    expect(prisma.account.count.mock.calls.every(([a]) => a.where.deletedAt === null)).toBe(true);
  });

  it('returns three funnel figures, a dense 30-day series and the signup conversion', async () => {
    const { svc } = make();
    const s = await svc.compute(now);
    expect(s.funnel).toEqual({ registered: 7, contributors: 7, creators: 7, publishedAuthors: 7 });
    expect(s.series).toHaveLength(30);
    expect(s.series[0].day).toBe('2026-11-14');
    expect(s.series[29].day).toBe('2026-12-13');
    expect(s.series[29]).toEqual({ day: '2026-12-13', visits: 0, uniques: 200, reads: 0, signups: 5 });
    expect(s.signupConversion).toBe(2.5);
  });

  it('uses three different predicates for the funnel', async () => {
    const { svc, prisma } = make();
    await svc.compute(now);
    const pw = { work: PUBLIC_CONTENT };
    const calls = prisma.account.count.mock.calls;
    expect(calls[1][0]).toEqual({ where: { deletedAt: null, OR: [{ comments: { some: { status: 'visible' } } }, { reviews: { some: { status: 'visible' } } }] } });
    expect(calls[2][0]).toEqual({ where: { deletedAt: null, OR: [{ workCredits: { some: pw } }, { illustrations: { some: PUBLIC_CONTENT } }] } });
    expect(calls[3][0]).toEqual({ where: { deletedAt: null, workCredits: { some: pw } } });
  });

  it('serves the cache within the minute and fails open', async () => {
    const { svc, redis, prisma } = make();
    await svc.stats();
    expect(redis.set).toHaveBeenCalledWith('admin:stats', expect.any(String), 'EX', 60);
    redis.get.mockResolvedValue(JSON.stringify({ users: 1 }));
    prisma.account.count.mockClear();
    expect(await svc.stats()).toEqual({ users: 1 });
    expect(prisma.account.count).not.toHaveBeenCalled();
  });

  it('has no conversion without visitors', async () => {
    const { svc, prisma } = make();
    prisma.dailyStat.findMany.mockResolvedValue([]);
    expect((await svc.compute(now)).signupConversion).toBeNull();
  });

  // ── 2026-08-05 addendum ──
  it('top genres: reads of the 30-day window (F-23 rollup) by genre of public works, best read first, bounded', async () => {
    const { svc, prisma } = make();
    prisma.$queryRaw.mockResolvedValueOnce([{ genre: 'Seinen', works: 4, reads: 900 }, { genre: 'Josei', works: 2, reads: 12 }]); // genres, then publications
    const s = await svc.compute(now);
    const sql = prisma.$queryRaw.mock.calls[0][0];
    expect(sql.sql).toContain('"DailyStat"');
    expect(sql.sql).toContain('LIMIT');
    expect(sql.values).toEqual(expect.arrayContaining([new Date('2026-11-14T00:00:00Z'), new Date('2026-12-14T00:00:00Z')])); // the window
    expect(s.topGenres).toEqual([{ genre: 'Seinen', works: 4, reads: 900 }, { genre: 'Josei', works: 2, reads: 12 }]);
  });

  it('interaction rate per top work: (likes + favoris + avis + commentaires) / lectures, comments on the work and its chapters', async () => {
    const { svc, prisma } = make();
    prisma.work.findMany.mockResolvedValue([
      { id: 'w1', slug: 'a', title: 'A', readCount: 200, likeCount: 10, favoriteCount: 5, reviewCount: 3 },
      { id: 'w2', slug: 'b', title: 'B', readCount: 0, likeCount: 1, favoriteCount: 0, reviewCount: 0 },
    ]);
    prisma.chapter.findMany.mockResolvedValue([{ id: 'c1', workId: 'w1' }]);
    prisma.comment.groupBy.mockResolvedValue([{ targetId: 'w1', _count: { _all: 2 } }, { targetId: 'c1', _count: { _all: 4 } }]);
    const s = await svc.compute(now);
    expect(prisma.comment.groupBy).toHaveBeenCalledWith({
      by: ['targetId'],
      where: { status: 'visible', OR: [{ targetType: 'work', targetId: { in: ['w1', 'w2'] } }, { targetType: 'chapter', targetId: { in: ['c1'] } }] },
      _count: { _all: true },
    });
    // (10 + 5 + 3 + 6) / 200 = 12 %; no read, no rate.
    expect(s.topWorks.map((w) => [w.id, w.comments, w.interactionRate])).toEqual([['w1', 6, 12], ['w2', 0, null]]);
  });

  it('publications per day and per type over the 30-day window, dense, from one bounded raw query', async () => {
    const { svc, prisma } = make();
    prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([ // genres, then publications
      { day: '2026-12-13', kind: 'chapters', n: 3 },
      { day: '2026-12-13', kind: 'works', n: 1 },
      { day: '2026-11-14', kind: 'illustrations', n: 2 },
    ]);
    const s = await svc.compute(now);
    expect(s.publications).toHaveLength(30);
    expect(s.publications[0]).toEqual({ day: '2026-11-14', works: 0, chapters: 0, illustrations: 2 });
    expect(s.publications[29]).toEqual({ day: '2026-12-13', works: 1, chapters: 3, illustrations: 0 });
    const sql = prisma.$queryRaw.mock.calls[1][0].sql as string;
    expect(sql).toContain('"Chapter"');
    expect(sql).toContain(`"moderationStatus" = 'visible'`);
  });
});
