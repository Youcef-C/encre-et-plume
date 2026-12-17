import type { Prisma } from '@prisma/client';
import { addDays } from '@encre-et-plume/shared';
import { changeOf, sharesOf, TrendsService } from './trends.service';
import { CREATOR_ACCOUNT_GATE, HAS_CREDIT, talentGate } from './talents.service';
import { parseTrendsQuery, type TrendsQuery } from './trends-query';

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
  const now = new Date('2026-12-17T10:00:00Z');
  async function statements(q: TrendsQuery = parseTrendsQuery({ window: '7' }, now)) {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([]) };
    await new TrendsService(prisma as never).trends(q, 'ed1');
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

  it('Task 36: every bound is a day of the period or of the equal-length one before it, never « today minus n »', async () => {
    const q = parseTrendsQuery({ from: '2026-12-01', to: '2026-12-10' }, now);
    const qs = await statements(q);
    expect(qs).toHaveLength(7);
    const daily = qs.find((s) => s.sql.includes('generate_series'))!;
    for (const s of qs.filter((x) => !x.sql.includes('GROUP BY p."region"'))) {
      expect(s.sql).not.toContain('now()');
      // the day after `to` ends every window; the daily series starts on the previous period's first day
      expect(s.values).toEqual(expect.arrayContaining([s === daily ? '2026-11-21' : q.period.from, addDays(q.period.to, 1)]));
    }
  });

  it('Task 36: the genre and format filters narrow every statement except the creator accounts count', async () => {
    const qs = await statements(parseTrendsQuery({ window: '30', genre: 'seinen,josei', format: 'histoire' }, now));
    const filtered = (s: Prisma.Sql) => (s.sql.match(/k\."genre" IN \(/g) ?? []).length;
    for (const s of qs) {
      if (s.sql.includes(`'creators'`)) {
        // works, chapters and reviews: three filtered branches; the accounts opened have no work to filter on
        expect(filtered(s)).toBe(3);
        expect(s.sql.split(`'creators'`)[1]).not.toContain('k."genre"');
      } else expect(filtered(s)).toBeGreaterThan(0);
      expect(s.values).toEqual(expect.arrayContaining(['Seinen', 'Josei']));
      expect(s.sql).toContain(`k."format" = 'Roman'`);
    }
    // the talents and the regions narrow on a credit of theirs that matches
    expect(qs.find((s) => s.sql.includes('WITH first AS'))!.sql).toContain(talentGate('ed1').sql);
    const manga = await statements(parseTrendsQuery({ format: 'manga' }, now));
    for (const s of manga) if (!s.sql.includes(`'creators'`) || s.sql.includes(`'works'`)) expect(s.sql).toContain(`k."format" NOT IN ('Roman', 'Illustration(s)')`);
  });

  it('Task 36: no filter, no extra predicate; the ranked lists take the row limit', async () => {
    const qs = await statements(parseTrendsQuery({ limit: '30' }, now));
    for (const s of qs) expect(s.sql).not.toContain('k."genre" IN');
    for (const key of ['WITH e AS', 'WITH first AS', 'HAVING count(*) >=', 'GROUP BY p."region"']) {
      expect(qs.find((s) => s.sql.includes(key) && s.sql.includes('LIMIT'))!.values).toContain(30);
    }
  });
});
