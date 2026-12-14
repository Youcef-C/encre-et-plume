/**
 * PE-2 visibility gates against a REAL Postgres: a mocked Prisma cannot prove the SQL excludes anyone.
 * Skips when the database is unreachable (same gate as scenario-compaction.integration.spec.ts).
 * The E&P database is on :5436; never point this at :5433 (another project's Postgres).
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

import { TalentsService } from './talents.service';

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
const accountIds: string[] = [];
const workIds: string[] = [];
const slug = (k: string) => `pe2-${tag}-${k}`;
let viewerId = '';

async function account(k: string, extra: Record<string, unknown> = {}) {
  const a = await prisma.account.create({
    data: { displayName: `PE-2 ${k}`, email: `${slug(k)}@example.test`, passwordHash: 'x', profileSlug: slug(k), ...extra },
  });
  accountIds.push(a.id);
  return a;
}

/** A creator with one follower and one published work credit; `rating` / `retired` shape the credit. */
async function creator(k: string, follower: string, opts: { rating?: string; retired?: boolean; deleted?: boolean } = {}) {
  const a = await account(k, opts.deleted ? { deletedAt: new Date() } : {});
  await prisma.profile.create({ data: { accountId: a.id, creatorRoles: ['dessinateur'], city: 'Lyon' } });
  const w = await prisma.work.create({
    data: { slug: slug(`w-${k}`), title: `PE-2 ${k}`, genre: 'Seinen', publishedAt: new Date(), audienceRating: opts.rating ?? 'Tous publics', complete: true },
  });
  workIds.push(w.id);
  await prisma.workCreator.create({ data: { workId: w.id, accountId: a.id, role: 'dessinateur', retiredAt: opts.retired ? new Date() : null } });
  await prisma.follow.create({ data: { followerId: follower, creatorId: a.id } });
  return a;
}

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    console.warn('talents.integration: database unreachable, skipping');
    return;
  }
  const viewer = await account('viewer', { role: 'editor', verified: true });
  viewerId = viewer.id;
  const reader = await account('reader');
  await creator('normal', reader.id);
  const blockedByMe = await creator('blocked-by-me', reader.id);
  const blocksMe = await creator('blocks-me', reader.id);
  await creator('only-18', reader.id, { rating: '18+' });
  await creator('retired', reader.id, { retired: true });
  await creator('tombstoned', reader.id, { deleted: true });
  await prisma.userBlock.create({ data: { blockerId: viewer.id, blockedId: blockedByMe.id, kind: 'block' } });
  await prisma.userBlock.create({ data: { blockerId: blocksMe.id, blockedId: viewer.id, kind: 'mute' } });
}, 30000);

afterAll(async () => {
  if (dbAvailable) {
    await prisma.userBlock.deleteMany({ where: { OR: [{ blockerId: { in: accountIds } }, { blockedId: { in: accountIds } }] } });
    await prisma.follow.deleteMany({ where: { OR: [{ followerId: { in: accountIds } }, { creatorId: { in: accountIds } }] } });
    await prisma.workCreator.deleteMany({ where: { workId: { in: workIds } } });
    await prisma.work.deleteMany({ where: { id: { in: workIds } } });
    await prisma.profile.deleteMany({ where: { accountId: { in: accountIds } } });
    await prisma.account.deleteMany({ where: { id: { in: accountIds } } });
  }
  await prisma.$disconnect();
});

it('returns only the normal creator: blocks (both directions), 18+ only, retired credit and tombstone are gated out', async () => {
  if (!dbAvailable) return;
  // The service clamps pages to 50 and the dev DB may hold more creators: run its statement unpaged.
  const rows = await prisma.$queryRaw<{ slug: string; abonnes: number; growth: number; completed: number }[]>(
    new TalentsService(prisma as never).buildQuery(viewerId, {}, 1, 100000),
  );
  const mine = rows.filter((t) => t.slug.startsWith(`pe2-${tag}-`));
  expect(mine.map((t) => t.slug)).toEqual([slug('normal')]);
  // one follower, no growth history: below the minimum audience, so no inflated 100 %
  expect(mine[0]).toMatchObject({ abonnes: 1, growth: 0, completed: 1 });
});
