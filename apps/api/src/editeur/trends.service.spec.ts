import type { Prisma } from '@prisma/client';
import { addDays } from '@encre-et-plume/shared';
import { changeOf, sharesOf, TrendsService } from './trends.service';
import { CREATOR_ACCOUNT_GATE, HAS_CREDIT, talentGate } from './talents.service';
import { asAdmin, parseTrendsQuery, trendsKey, type TrendsQuery } from './trends-query';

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
  const noCache = () => ({ get: jest.fn().mockResolvedValue(null), set: jest.fn().mockResolvedValue(undefined) });
  async function statements(q: TrendsQuery = parseTrendsQuery({ window: '7' }, now)) {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([]) };
    await new TrendsService(prisma as never, noCache() as never).trends(q, 'ed1');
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

  it('Task 36 fix: 60 s Redis cache per viewer and normalised query (« Nouveaux talents » follows the viewer), fail-open', async () => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([]) };
    const redis = noCache();
    const svc = new TrendsService(prisma as never, redis as never);
    const q = parseTrendsQuery({ window: '7', genre: 'seinen', limit: '20' }, now);
    const value = await svc.trends(q, 'ed1');
    expect(redis.get).toHaveBeenCalledWith(`trends:ed1:${trendsKey(q)}`);
    expect(redis.set).toHaveBeenCalledWith(`trends:ed1:${trendsKey(q)}`, JSON.stringify(value), 'EX', 60);
    prisma.$queryRaw.mockClear();
    redis.get.mockResolvedValue(JSON.stringify({ cached: true }));
    expect(await svc.trends(q, 'ed1')).toEqual({ cached: true });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    redis.get.mockResolvedValue(null);
    await svc.trends(q, 'ed2');
    expect(redis.get).toHaveBeenLastCalledWith(`trends:ed2:${trendsKey(q)}`); // another viewer, another entry
  });

  it('Task 36 fix: mostRead ranks genres and works by the period reads of the same filtered series, bounded', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([
        { kind: 'work', id: 'w2', slug: 'b', label: 'B', works: 1, reads: 40 },
        { kind: 'genre', id: null, slug: null, label: 'Josei', works: 1, reads: 40 },
        { kind: 'work', id: 'w1', slug: 'a', label: 'A', works: 1, reads: 900 },
        { kind: 'genre', id: null, slug: null, label: 'Seinen', works: 3, reads: 900 },
      ]),
    };
    const q = parseTrendsQuery({ window: '30', genre: 'seinen', format: 'manga' }, now);
    const r = await new TrendsService(prisma as never, noCache() as never).mostRead(q, 8, 5);
    expect(r).toEqual({
      genres: [{ genre: 'Seinen', works: 3, reads: 900 }, { genre: 'Josei', works: 1, reads: 40 }],
      works: [{ id: 'w1', slug: 'a', title: 'A', reads: 900 }, { id: 'w2', slug: 'b', title: 'B', reads: 40 }],
    });
    const sql = prisma.$queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(sql.sql).toContain('"DailyStat"');
    expect(sql.sql).toContain('k."genre" IN');
    expect(sql.values).toEqual(expect.arrayContaining(['Seinen', q.period.from, addDays(q.period.to, 1), 8, 5]));
  });

  it('Task 36 fix 2: the admin scope counts every public work (18+ and opted-out included), drops the radar gates, keeps the admin\'s own blocks', async () => {
    const pub = await statements(parseTrendsQuery({ window: '7' }, now));
    const adm = await statements(asAdmin(parseTrendsQuery({ window: '7' }, now)));
    expect(adm).toHaveLength(7);
    const all = (qs: Prisma.Sql[]) => qs.map((s) => `${s.sql} ${JSON.stringify(s.values)}`).join('\n'); // the opt-out key is a bound value
    for (const gate of ['"audienceRating" <>', 'espace_editeurs', '"retiredAt" IS NULL']) {
      expect(all(pub)).toContain(gate);
      expect(all(adm)).not.toContain(gate);
    }
    for (const s of adm) if (!s.sql.includes(`'creators'`) || s.sql.includes(`'works'`)) expect(s.sql).toContain(`"moderationStatus" = 'visible'`); // taken-down works stay out
    const talents = adm.find((s) => s.sql.includes('WITH first AS'))!;
    expect(talents.sql).toContain(CREATOR_ACCOUNT_GATE.sql); // deleted accounts stay out
    expect(talents.sql).not.toContain('"Follow" fo'); // no follower asked
    expect(talents.sql).toContain('b."blockerId" = '); // the admin's own blocks only
    expect(talents.sql).not.toContain('b."blockerId" = a."id"');
    expect(talents.values).toContain('ed1');
    expect(adm.find((s) => s.sql.includes('GROUP BY p."region"'))!.sql).toContain(CREATOR_ACCOUNT_GATE.sql);
  });

  it('Task 36 fix 2: the cache keeps the scopes apart', async () => {
    const redis = noCache();
    const svc = new TrendsService({ $queryRaw: jest.fn().mockResolvedValue([]) } as never, redis as never);
    const q = parseTrendsQuery({ window: '7' }, now);
    await svc.trends(q, 'a1');
    await svc.trends(asAdmin(q), 'a1');
    expect(redis.set.mock.calls.map(([k]) => k)).toEqual([`trends:a1:${trendsKey(q)}`, `trends:a1:${trendsKey(asAdmin(q))}`]);
    expect(redis.set.mock.calls[0][0]).not.toBe(redis.set.mock.calls[1][0]);
  });
});
