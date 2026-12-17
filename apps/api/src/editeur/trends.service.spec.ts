import type { Prisma } from '@prisma/client';
import { changeOf, sharesOf, TrendsService } from './trends.service';
import { CREATOR_ACCOUNT_GATE, HAS_CREDIT, talentGate } from './talents.service';

describe('Task 34 trends helpers', () => {
  it('changeOf: the real change, and none under TREND_MIN_READS before (the tile then says the previous value in words)', () => {
    expect(changeOf(0, 4)).toBeNull(); // 4 then 0 is not « −40 % »
    expect(changeOf(12, 6)).toBeNull(); // 6 then 12 is not « +60 % »
    expect(changeOf(3, 0)).toBeNull();
    expect(changeOf(0, 0)).toBeNull();
    expect(changeOf(30, 20)).toBe(50);
    expect(changeOf(112, 100)).toBe(12);
    expect(changeOf(80, 100)).toBe(-20);
    expect(changeOf(0, 10)).toBe(-100);
    expect(changeOf(10, 10)).toBe(0);
  });

  it('sharesOf: whole percentages that always add to 100 (largest remainder), zeros when nothing', () => {
    expect(sharesOf([1, 1, 1])).toEqual([34, 33, 33]);
    expect(sharesOf([2, 1])).toEqual([67, 33]);
    expect(sharesOf([1, 0])).toEqual([100, 0]);
    expect(sharesOf([0, 0])).toEqual([0, 0]);
    expect(sharesOf([])).toEqual([]);
    const many = sharesOf([7, 13, 29, 3, 3, 3, 1, 1, 40]);
    expect(many.reduce((a, b) => a + b, 0)).toBe(100);
  });
});

describe('TrendsService statements (Task 34)', () => {
  async function statements() {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([]) };
    await new TrendsService(prisma as never).trends(7, 'ed1');
    return prisma.$queryRaw.mock.calls.map(([q]) => q as Prisma.Sql);
  }

  it('« Nouveaux talents » applies the radar talent gate whole (follower included) for this viewer', async () => {
    const q = (await statements()).find((s) => s.sql.includes('WITH first AS'))!;
    expect(q.sql).toContain(talentGate('ed1').sql);
    expect(q.sql).toContain('"Follow" fo');
    expect(q.values).toContain('ed1');
  });

  it('« Où sont les talents » and the creator count use the radar creator part, with no viewer', async () => {
    const qs = await statements();
    const regions = qs.find((s) => s.sql.includes('GROUP BY p."region"'))!;
    expect(regions.sql).toContain(CREATOR_ACCOUNT_GATE.sql);
    expect(regions.sql).toContain(HAS_CREDIT.sql);
    expect(regions.sql).not.toContain('"UserBlock"');
    expect(regions.values).not.toContain('ed1');
    expect(qs.find((s) => s.sql.includes(`'creators'`))!.sql).toContain(CREATOR_ACCOUNT_GATE.sql);
  });
});
