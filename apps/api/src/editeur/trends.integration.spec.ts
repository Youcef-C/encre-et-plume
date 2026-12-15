/**
 * PE-5 against a REAL Postgres: the SQL is the logic (windows, thresholds, visibility gates).
 * Skips when the database is unreachable. The E&P database is on :5436; never :5433.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

import { TrendsService } from './trends.service';
import { dbUnreachable } from '../prisma/db-gate';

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
  const r = await new TrendsService(prisma as never).trends(7);
  expect(r.window).toBe(7);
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
  const r = await new TrendsService(prisma as never).trends(30);
  // every stat sits inside the last 30 days: no prior half, so everything is new
  const mine = r.acceleratingTitles.filter((t) => t.slug.startsWith(`pe5-${tag}-`));
  expect(mine.length).toBeGreaterThan(0);
  expect(mine.every((t) => t.isNew)).toBe(true);
});
