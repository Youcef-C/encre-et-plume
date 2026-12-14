import { AdminStatsService } from './admin-stats.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';

function make() {
  const prisma = {
    account: { count: jest.fn().mockResolvedValue(7) },
    work: {
      count: jest.fn().mockResolvedValue(3),
      aggregate: jest.fn().mockResolvedValue({ _sum: { readCount: null } }),
      findMany: jest.fn().mockResolvedValue([]),
    },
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
});
