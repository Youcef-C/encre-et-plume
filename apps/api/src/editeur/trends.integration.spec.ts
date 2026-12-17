/**
 * PE-5 against a REAL Postgres: the SQL is the logic (windows, thresholds, visibility gates).
 * Skips when the database is unreachable. The E&P database is on :5436; never :5433.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

import { TREND_FIGURES, type TrendFigureKey, type TrendFormat, type TrendsResponse } from '@encre-et-plume/shared';
import { TrendsService, changeOf } from './trends.service';
import { asAdmin, parseTrendsQuery, type TrendsQuery } from './trends-query';
import { dbUnreachable } from '../prisma/db-gate';

/** The 60 s Redis cache stays out of the way: every call reads the database. */
const NO_CACHE = { get: async () => null, set: async () => undefined };
/** A preset window, as GET /editeur/trends?window=… parses it. */
const win = (w: number, over: Partial<TrendsQuery> = {}): TrendsQuery => ({ ...parseTrendsQuery({ window: String(w) }), ...over });

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
let creatorId = '';
let deletedId = '';
const ids: Record<string, string> = {};
const workIds: string[] = [];
const BIG = 1_000_000; // outranks anything the shared dev database holds, so the top 10 always shows ours
const daysAgo = (n: number) => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() - n));

async function work(k: string, genre: string, recent: number, prior: number, extra: Record<string, unknown> = {}, creator = creatorId) {
  const w = await prisma.work.create({
    data: { slug: `pe5-${tag}-${k}`, title: `PE-5 ${k}`, genre, publishedAt: new Date(), ...extra },
  });
  workIds.push(w.id);
  ids[k] = w.id;
  await prisma.workCreator.create({ data: { workId: w.id, accountId: creator, role: 'scenariste' } });
  if (recent) await prisma.dailyStat.create({ data: { day: daysAgo(2), metric: 'reads', dim: w.id, value: recent } });
  if (prior) await prisma.dailyStat.create({ data: { day: daysAgo(10), metric: 'reads', dim: w.id, value: prior } });
  return w;
}

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    dbUnreachable('trends.integration');
    return;
  }
  const mk = (k: string, extra = {}) =>
    prisma.account.create({ data: { displayName: `PE-5 ${k}`, email: `pe5-${tag}-${k}@example.test`, passwordHash: 'x', profileSlug: `pe5-${tag}-${k}`, ...extra } });
  creatorId = (await mk('creator')).id;
  deletedId = (await mk('gone', { deletedAt: new Date() })).id;
  const G = `Genre ${tag}`;
  await work('rising', G, BIG * 3, BIG);
  await work('steady', `Plat ${tag}`, BIG, BIG);
  await work('falling', `Baisse ${tag}`, BIG, BIG * 2);
  await work('tiny', `Mince ${tag}`, 5, 1);
  await work('jump', `Saut ${tag}`, 10, 1); // 1 to 10 reads: the base is floored, so +90 %, never +900 %
  await work('fresh', `Neuf ${tag}`, BIG, 0);
  await work('draft', `Brouillon ${tag}`, BIG * 5, BIG, { publishedAt: null });
  await work('adult', `Adulte ${tag}`, BIG * 5, BIG, { audienceRating: '18+' });
  await work('revoked', `Révoqué ${tag}`, BIG * 5, BIG, { moderationStatus: 'hidden' });
  await work('orphan', `Orphelin ${tag}`, BIG * 5, BIG, {}, deletedId);
  await work('opted-out', `Retiré ${tag}`, BIG * 5, BIG, { rightsOptOuts: ['espace_editeurs'] }); // CS-11: withdrawn from the editor space
}, 30000);

afterAll(async () => {
  if (dbAvailable) {
    await prisma.dailyStat.deleteMany({ where: { dim: { in: workIds } } });
    await prisma.workCreator.deleteMany({ where: { workId: { in: workIds } } });
    await prisma.work.deleteMany({ where: { id: { in: workIds } } });
    await prisma.account.deleteMany({ where: { profileSlug: { startsWith: `pe5-${tag}-` } } });
  }
  await prisma.$disconnect();
});

it('ranks rising titles and genres by momentum over the window, and gates everything not public or withdrawn from the editor space', async () => {
  if (!dbAvailable) return;
  const r = await new TrendsService(prisma as never, NO_CACHE as never).trends(win(7), randomUUID());
  expect(r.period.days).toBe(7);
  const mine = r.acceleratingTitles.filter((t) => t.slug.startsWith(`pe5-${tag}-`));
  // a work with no read before the window is « new » and ranks on the floored base; steady, falling, tiny and every gated work are out
  expect(mine.map((t) => t.slug)).toEqual([`pe5-${tag}-fresh`, `pe5-${tag}-rising`, `pe5-${tag}-jump`]);
  expect(mine[0]).toMatchObject({ isNew: true, reads: BIG });
  expect(mine[1]).toMatchObject({ acceleration: 200, reads: BIG * 3, isNew: false });
  expect(mine[2]).toMatchObject({ acceleration: 90, isNew: false });
  const genres = r.risingGenres.filter((g) => g.genre.endsWith(tag));
  expect(genres.map((g) => g.genre)).toEqual([`Neuf ${tag}`, `Genre ${tag}`, `Saut ${tag}`]);
  expect(genres[2]).toMatchObject({ momentum: 90, isNew: false });
});

it('a 30 day window sees the same reads in its current half', async () => {
  if (!dbAvailable) return;
  const r = await new TrendsService(prisma as never, NO_CACHE as never).trends(win(30), randomUUID());
  // every stat sits inside the last 30 days: no prior half, so everything is new
  const mine = r.acceleratingTitles.filter((t) => t.slug.startsWith(`pe5-${tag}-`));
  expect(mine.length).toBeGreaterThan(0);
  expect(mine.every((t) => t.isNew)).toBe(true);
});

/**
 * Task 34: the statistics around the two lists. The dev database is shared, so every global figure is checked as the
 * difference this fixture makes against a reading taken before it (other specs write « now », which no window
 * includes: windows are finished UTC days, today excluded); lists are checked on this fixture's own rows.
 */
describe('Task 34: chiffres clés, lectures par jour, parts, talents, notes, régions, formats', () => {
  const t = randomUUID().slice(0, 8);
  const s = (k: string) => `t34-${t}-${k}`;
  const G1 = `Un ${t}`;
  const G2 = `Deux ${t}`;
  const K = 10_000;
  const at = (n: number) => new Date(daysAgo(n).getTime() + 12 * 3_600_000); // noon UTC, n days ago
  const iso = (n: number) => daysAgo(n).toISOString().slice(0, 10);
  const A: Record<string, string> = {};
  const W: Record<string, string> = {};
  const svc = () => new TrendsService(prisma as never, NO_CACHE as never);
  let base7: TrendsResponse;
  let base30: TrendsResponse;
  let baseRoman: TrendsResponse;
  let baseCustom: TrendsResponse;
  let baseAdmin: TrendsResponse;
  /** Task 36 fix 2: the admin scope over 7 days, deep enough for every row of this fixture. */
  const admin7 = () => asAdmin(win(7, { limit: 50 }));
  /** Task 36: « Format : Histoire » (Roman) over 7 days, and a custom 2-day period (3 and 2 days ago). */
  const roman = () => win(7, { format: 'histoire' });
  const custom = () => parseTrendsQuery({ from: iso(3), to: iso(2) });

  async function person(k: string, o: { roles?: string[]; region?: string; created?: Date; deleted?: boolean; role?: 'editor' } = {}) {
    const a = await prisma.account.create({
      data: {
        displayName: `T34 ${k}`, email: `${s(k)}@example.test`, passwordHash: 'x', profileSlug: s(k), createdAt: o.created ?? at(3),
        ...(o.deleted ? { deletedAt: new Date() } : {}), ...(o.role ? { role: o.role } : {}),
      },
    });
    A[k] = a.id;
    await prisma.profile.create({ data: { accountId: a.id, creatorRoles: o.roles ?? ['dessinateur'], city: 'Rennes', ...(o.region ? { country: 'FR', region: o.region } : {}) } });
  }
  async function work(k: string, creator: string, publishedAt: Date | null, extra: Record<string, unknown> = {}, retired = false) {
    const w = await prisma.work.create({ data: { slug: s(k), title: `T34 ${k}`, genre: G1, publishedAt, ...extra } });
    W[k] = w.id;
    await prisma.workCreator.create({ data: { workId: w.id, accountId: A[creator]!, role: 'scenariste', ...(retired ? { retiredAt: new Date() } : {}) } });
  }
  const reads = (k: string, n: number, value: number) => prisma.dailyStat.create({ data: { day: daysAgo(n), metric: 'reads', dim: W[k]!, value } });
  const review = (k: string, n: number, story: number, art: number, extra: Record<string, unknown> = {}) =>
    prisma.review.create({ data: { workId: W[k]!, authorName: 'T34', storyRating: story, artRating: art, text: 'x', createdAt: at(n), ...extra } });
  const chapter = (k: string, number: number, n: number, status: 'published' | 'draft' = 'published') =>
    prisma.chapter.create({ data: { workId: W[k]!, number, status, publishAt: at(n) } });
  const follow = (f: string, c: string, n: number) => prisma.follow.create({ data: { followerId: A[f]!, creatorId: A[c]!, createdAt: at(n) } });
  const fig = (r: TrendsResponse, k: TrendFigureKey) => r.keyFigures.find((f) => f.key === k)!;
  const day = (r: TrendsResponse, n: number) => r.dailyReads.find((d) => d.day === iso(n)) ?? { reads: 0, previous: 0 };
  const fmt = (r: TrendsResponse, f: TrendFormat) => r.formats.find((x) => x.format === f)?.reads ?? 0;
  const region = (r: TrendsResponse, name: string) => r.talentRegions.find((x) => x.region === name)?.creators ?? 0;

  beforeAll(async () => {
    if (!dbAvailable) return;
    [base7, base30] = [await svc().trends(win(7), randomUUID()), await svc().trends(win(30), randomUUID())];
    [baseRoman, baseCustom] = [await svc().trends(roman(), randomUUID()), await svc().trends(custom(), randomUUID())];
    baseAdmin = await svc().trends(admin7(), randomUUID());

    await person('viewer', { role: 'editor', roles: ['scenariste'] }); // staff, never a creator
    await person('a', { region: 'Bretagne' });
    await person('b', { region: 'Bretagne', roles: ['scenariste'], created: at(10) });
    await person('c');
    await person('d'); // blocks the viewer
    await person('e'); // published, but nobody follows them: the radar does not show them
    await person('old', { region: 'Bretagne', created: at(200) });
    await person('ret', { region: 'Bretagne' });
    await person('gone', { region: 'Bretagne', deleted: true });
    await person('adult', { region: 'Bretagne' });
    for (const f of ['f1', 'f2', 'f3', 'f4']) await person(f, { roles: [] }); // readers

    await work('a', 'a', at(2));
    await work('roman', 'a', at(2), { format: 'Roman' });
    await work('illu', 'a', at(2), { format: 'Illustration(s)', genre: G2 });
    await work('hidden', 'a', at(2), { moderationStatus: 'hidden' });
    await work('optout', 'a', at(2), { rightsOptOuts: ['espace_editeurs'] });
    await work('draft', 'a', null);
    await work('c', 'c', at(3), { format: 'One-shot', genre: G2 });
    await work('d', 'd', at(3));
    await work('e', 'e', at(3));
    await work('b', 'b', at(10));
    await work('old1', 'old', at(100));
    await work('old2', 'old', at(2));
    await work('ret', 'ret', at(2), {}, true); // its only credit is retired
    await work('gone', 'gone', at(2));
    await work('adult', 'adult', at(2), { audienceRating: '18+' });
    await prisma.userBlock.create({ data: { blockerId: A['d']!, blockedId: A['viewer']!, kind: 'block' } });

    await reads('a', 2, 100 * K);
    await reads('a', 7, 7); // the window's first day
    await reads('a', 0, 999); // today: not finished, never counted
    await reads('a', 10, 40);
    await reads('a', 14, 3); // the previous window's first day
    await reads('a', 15, 5); // before both windows
    await reads('c', 3, 50 * K);
    await reads('roman', 1, 30 * K);
    await reads('illu', 2, 20);
    for (const k of ['adult', 'hidden', 'optout', 'ret', 'gone', 'draft']) await reads(k, 2, 1000 * K);

    await chapter('a', 1, 1);
    await chapter('a', 2, 6);
    await chapter('a', 3, 1, 'draft');
    await chapter('a', 4, 9);
    await chapter('a', 5, 0);
    await chapter('adult', 1, 1);

    await review('a', 1, 5, 5);
    await review('a', 1, 5, 4);
    await review('a', 1, 4, 4);
    await review('a', 9, 3, 3);
    await review('a', 1, 1, 1, { status: 'hidden' });
    await review('a', 1, 1, 1, { authorId: A['gone'] }); // a deleted account's review is not counted
    for (let i = 0; i < 3; i++) await review('c', 2, 5, 5);
    for (let i = 0; i < 2; i++) await review('old2', 2, 5, 5); // under TOP_RATED_MIN_REVIEWS
    for (let i = 0; i < 3; i++) await review('adult', 2, 5, 5);

    for (const f of ['f1', 'f2', 'f3']) await follow(f, 'a', 1);
    await follow('f4', 'a', 9);
    await follow('f1', 'c', 2);
    await follow('f2', 'c', 0);
    await follow('f1', 'b', 5);
    await follow('f2', 'b', 5);
    for (const f of ['f1', 'f2', 'f3', 'f4']) {
      await follow(f, 'd', 1);
      await follow(f, 'old', 1);
    }
  }, 60000);

  afterAll(async () => {
    if (!dbAvailable) return;
    const accounts = Object.values(A);
    const works = Object.values(W);
    await prisma.follow.deleteMany({ where: { creatorId: { in: accounts } } });
    await prisma.userBlock.deleteMany({ where: { blockerId: { in: accounts } } });
    await prisma.review.deleteMany({ where: { workId: { in: works } } });
    await prisma.chapter.deleteMany({ where: { workId: { in: works } } });
    await prisma.dailyStat.deleteMany({ where: { dim: { in: works } } });
    await prisma.workCreator.deleteMany({ where: { workId: { in: works } } });
    await prisma.work.deleteMany({ where: { id: { in: works } } });
    await prisma.profile.deleteMany({ where: { accountId: { in: accounts } } });
    await prisma.account.deleteMany({ where: { id: { in: accounts } } });
  });

  it('chiffres clés: each figure over the window and the window before, every gate applied', async () => {
    if (!dbAvailable) return;
    const r = await svc().trends(win(7), A['viewer']!);
    expect(r.keyFigures.map((f) => f.key)).toEqual(['reads', 'works', 'chapters', 'reviews', 'creators']);
    const delta = (k: TrendFigureKey) => [fig(r, k).value - fig(base7, k).value, fig(r, k).previous - fig(base7, k).previous];
    expect(delta('reads')).toEqual([100 * K + 7 + 50 * K + 30 * K + 20, 40 + 3]);
    expect(delta('works')).toEqual([7, 1]); // a, roman, illu, c, d, e, old2; b before
    expect(delta('chapters')).toEqual([2, 1]);
    expect(delta('reviews')).toEqual([8, 1]); // a 3, c 3, old2 2; a's older one before
    expect(delta('creators')).toEqual([6, 1]); // a, c, d, e, ret, adult; b before
    for (const f of r.keyFigures) expect(f.change).toBe(changeOf(f.value, f.previous));
  });

  it('lectures par jour: every finished day of the window, oldest first, paired with the same day one window earlier', async () => {
    if (!dbAvailable) return;
    const r = await svc().trends(win(7), A['viewer']!);
    expect(r.dailyReads.map((d) => d.day)).toEqual([7, 6, 5, 4, 3, 2, 1].map(iso));
    const delta = (n: number) => [day(r, n).reads - day(base7, n).reads, day(r, n).previous - day(base7, n).previous];
    expect(delta(7)).toEqual([7, 3]);
    expect(delta(3)).toEqual([50 * K, 40]);
    expect(delta(2)).toEqual([100 * K + 20, 0]);
    expect(delta(1)).toEqual([30 * K, 0]);
    expect(r.dailyReads.reduce((n, d) => n + d.reads, 0)).toBe(fig(r, 'reads').value);
    const r30 = await svc().trends(win(30), A['viewer']!);
    expect(r30.dailyReads).toHaveLength(30);
    expect(r30.dailyReads[29]!.day).toBe(iso(1));
  });

  it('part des lectures par genre and formats: shares of the window reads that add up to 100', async () => {
    if (!dbAvailable) return;
    const r = await svc().trends(win(7), A['viewer']!);
    expect(r.genreShares.find((g) => g.genre === G1)?.reads).toBe(100 * K + 7 + 30 * K);
    expect(r.genreShares.find((g) => g.genre === G2)?.reads).toBe(50 * K + 20);
    expect(r.genreShares.length).toBeLessThanOrEqual(9);
    expect(r.genreShares.reduce((n, g) => n + g.share, 0)).toBe(100);
    expect(r.formats.map((f) => f.format)).toEqual(['manga', 'histoire']);
    expect(fmt(r, 'manga') - fmt(base7, 'manga')).toBe(100 * K + 7 + 50 * K); // Manga and One-shot; the collection is neither
    expect(fmt(r, 'histoire') - fmt(base7, 'histoire')).toBe(30 * K);
    expect(r.formats.reduce((n, f) => n + f.share, 0)).toBe(100);
  });

  it('nouveaux talents: first published work inside the window, ranked by follows gained in it, radar gates', async () => {
    if (!dbAvailable) return;
    const mine = (r: TrendsResponse) => r.newTalents.filter((x) => x.slug.startsWith(`t34-${t}-`));
    const r = await svc().trends(win(7), A['viewer']!);
    // old published long ago, b before the window, d blocks the viewer, e has no follower, ret only has a retired credit,
    // gone is deleted, adult only 18+
    expect(mine(r).map((x) => [x.slug, x.followersGained])).toEqual([[s('a'), 3], [s('c'), 1]]);
    expect(mine(r)[0]).toMatchObject({ creatorId: A['a'], name: 'T34 a', role: 'dessinateur', city: 'Rennes', avatar: null });
    const r30 = await svc().trends(win(30), A['viewer']!);
    expect(mine(r30).map((x) => [x.slug, x.followersGained])).toEqual([[s('a'), 4], [s('b'), 2], [s('c'), 1]]);
    expect(mine(r30)[1]!.role).toBe('scenariste');
    expect(base30.newTalents.length).toBeLessThanOrEqual(10); // the default rows (Task 36: `limit`)
  });

  it('les mieux notées: at least 3 counted reviews posted in the period, best average first, the work page numbers over 30 days', async () => {
    if (!dbAvailable) return;
    const r7 = await svc().trends(win(7), A['viewer']!);
    // Task 36: the period applies; a's review of 9 days ago is out of the 7 days
    expect(r7.topRated.filter((x) => x.slug.startsWith(`t34-${t}-`)).map((x) => [x.slug, x.average, x.reviews])).toEqual([[s('c'), 5, 3], [s('a'), 4.5, 3]]);
    const r = await svc().trends(win(30), A['viewer']!);
    const mine = r.topRated.filter((x) => x.slug.startsWith(`t34-${t}-`));
    expect(mine.map((x) => [x.slug, x.average, x.reviews])).toEqual([[s('c'), 5, 3], [s('a'), 4.125, 4]]);
    // the work page's own aggregate (works.service): visible reviews, author absent or not deleted
    const page = await prisma.review.aggregate({
      where: { workId: W['a']!, status: 'visible', OR: [{ authorId: null }, { author: { deletedAt: null } }] },
      _avg: { storyRating: true, artRating: true },
      _count: { _all: true },
    });
    expect(mine[1]!.average).toBeCloseTo(((page._avg.storyRating ?? 0) + (page._avg.artRating ?? 0)) / 2, 10);
    expect(mine[1]!.reviews).toBe(page._count._all);
  });

  it('où sont les talents: creators with a counted published work, by French region', async () => {
    if (!dbAvailable) return;
    const r = await svc().trends(win(7), A['viewer']!);
    expect(region(r, 'Bretagne') - region(base7, 'Bretagne')).toBe(3); // a, b, old; ret, gone, adult are not counted
    expect(r.talentRegions.length).toBeLessThanOrEqual(10);
    const counts = r.talentRegions.map((x) => x.creators);
    expect(counts).toEqual([...counts].sort((x, y) => y - x));
  });

  it('Task 36: « Format : Histoire » narrows every section with a work, the creator accounts count stays whole', async () => {
    if (!dbAvailable) return;
    const r = await svc().trends(roman(), A['viewer']!);
    const delta = (k: TrendFigureKey) => [fig(r, k).value - fig(baseRoman, k).value, fig(r, k).previous - fig(baseRoman, k).previous];
    expect(delta('reads')).toEqual([30 * K, 0]); // the Roman only
    expect(delta('works')).toEqual([1, 0]);
    expect(delta('chapters')).toEqual([0, 0]); // a's chapters are on a manga
    expect(delta('reviews')).toEqual([0, 0]);
    expect(delta('creators')).toEqual([6, 1]); // no work to filter on: the page says so
    expect(day(r, 1).reads - day(baseRoman, 1).reads).toBe(30 * K);
    expect(day(r, 2).reads - day(baseRoman, 2).reads).toBe(0);
    expect(r.formats.map((f) => f.format)).toEqual(['manga', 'histoire']);
    expect(fmt(r, 'manga')).toBe(0);
    expect(r.newTalents.filter((x) => x.slug.startsWith(`t34-${t}-`)).map((x) => x.slug)).toEqual([s('a')]); // c has no Roman
    expect(region(r, 'Bretagne') - region(baseRoman, 'Bretagne')).toBe(1); // a only
    expect(r.topRated.filter((x) => x.slug.startsWith(`t34-${t}-`))).toEqual([]);
    expect(r.acceleratingTitles.filter((x) => x.slug.startsWith(`t34-${t}-`)).map((x) => x.slug)).toEqual([s('roman')]);
  });

  it('Task 36: a custom period (3 and 2 days ago) against the two days before it', async () => {
    if (!dbAvailable) return;
    const r = await svc().trends(custom(), A['viewer']!);
    expect(r.period).toMatchObject({ from: iso(3), to: iso(2), days: 2, prevFrom: iso(5), prevTo: iso(4) });
    expect(r.dailyReads.map((d) => d.day)).toEqual([iso(3), iso(2)]);
    expect(fig(r, 'reads').value - fig(baseCustom, 'reads').value).toBe(50 * K + 100 * K + 20);
    expect(fig(r, 'reads').previous - fig(baseCustom, 'reads').previous).toBe(0);
    expect(fig(r, 'works').value - fig(baseCustom, 'works').value).toBe(7); // a, roman, illu, old2 (2 days ago); c, d, e (3 days ago)
  });

  it('Task 36 fix: mostRead (admin « Genres » and « Œuvres les plus lues ») ranks the period reads of the same gated, filtered series', async () => {
    if (!dbAvailable) return;
    const r = await svc().mostRead(win(7, { genres: [G1] }), 8, 5);
    // G1 only: a 100 007 reads, the Roman 30 000; the gated works (18+, hidden, withdrawn, retired, deleted, draft) are out
    expect(r.works.map((w) => [w.slug, w.reads])).toEqual([[s('a'), 100 * K + 7], [s('roman'), 30 * K]]);
    expect(r.genres).toEqual([{ genre: G1, works: 2, reads: 130 * K + 7 }]);
    // and it equals the Tendances reads for the same query (one source for « lectures »)
    const t = await svc().trends(win(7, { genres: [G1] }), A['viewer']!);
    expect(t.genreShares.find((g) => g.genre === G1)?.reads).toBe(130 * K + 7);
  });

  it('Task 36 fix 2: the admin scope sees at least what publishers see; 18+, withdrawn and retired-credit works only there', async () => {
    if (!dbAvailable) return;
    const pub = await svc().trends(win(7, { limit: 50 }), A['viewer']!);
    const adm = await svc().trends(admin7(), A['viewer']!);
    const delta = (r: TrendsResponse, base: TrendsResponse, k: TrendFigureKey) => fig(r, k).value - fig(base, k).value;
    // adult (18+), optout (withdrawn from the editor space), ret (a retired credit only) and gone (its creator deleted):
    // 1 000 × K reads each, counted for the admin only; the draft and the taken-down work for nobody
    expect(delta(adm, baseAdmin, 'reads')).toBe(delta(pub, base7, 'reads') + 4 * 1000 * K);
    expect([delta(adm, baseAdmin, 'works'), delta(adm, baseAdmin, 'chapters'), delta(adm, baseAdmin, 'reviews'), delta(adm, baseAdmin, 'creators')]).toEqual([11, 3, 11, 6]);
    for (const k of TREND_FIGURES) expect(fig(adm, k).value).toBeGreaterThanOrEqual(fig(pub, k).value);
    const titles = (r: TrendsResponse) => r.acceleratingTitles.map((x) => x.slug).filter((slug) => slug.startsWith(`t34-${t}-`));
    expect(titles(adm)).toEqual(expect.arrayContaining([s('adult'), s('optout'), s('ret'), s('gone')]));
    for (const k of ['adult', 'optout', 'ret', 'gone']) expect(titles(pub)).not.toContain(s(k));
    for (const k of ['hidden', 'draft']) expect(titles(adm)).not.toContain(s(k));
    expect(day(adm, 2).reads - day(baseAdmin, 2).reads).toBe(100 * K + 20 + 4 * 1000 * K);
    // new talents: no follower asked (e), only the admin's own blocks (d blocked the viewer, not the reverse), the deleted
    // account out (gone), first publication inside the period (not b, not old)
    const talents = (r: TrendsResponse) => r.newTalents.map((x) => x.slug).filter((slug) => slug.startsWith(`t34-${t}-`));
    expect(talents(adm).sort()).toEqual(['a', 'adult', 'c', 'd', 'e', 'ret'].map(s).sort());
    expect(talents(pub).sort()).toEqual(['a', 'c'].map(s).sort());
    await prisma.userBlock.create({ data: { blockerId: A['viewer']!, blockedId: A['e']!, kind: 'block' } });
    expect(talents(await svc().trends(admin7(), A['viewer']!))).not.toContain(s('e')); // this admin's own block is kept
    // where the talents are: a, b, old, ret (retired credit) and adult (18+ credit) for the admin; gone stays out
    expect(region(adm, 'Bretagne') - region(baseAdmin, 'Bretagne')).toBe(5);
    expect(region(pub, 'Bretagne') - region(base7, 'Bretagne')).toBe(3);
  });
});
