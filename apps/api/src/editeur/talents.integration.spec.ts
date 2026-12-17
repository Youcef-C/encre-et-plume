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
import { dbUnreachable } from '../prisma/db-gate';

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
const accountIds: string[] = [];
const workIds: string[] = [];
const slug = (k: string) => `pe2-${tag}-${k}`;
let viewerId = '';
let otherEditorId = '';

async function account(k: string, extra: Record<string, unknown> = {}) {
  const a = await prisma.account.create({
    data: { displayName: `PE-2 ${k}`, email: `${slug(k)}@example.test`, passwordHash: 'x', profileSlug: slug(k), ...extra },
  });
  accountIds.push(a.id);
  return a;
}

/** A creator with one follower and one published work credit; `rating` / `retired` shape the credit. */
async function creator(k: string, follower: string, opts: { rating?: string; retired?: boolean; deleted?: boolean; revoked?: boolean; optOut?: boolean } = {}) {
  const a = await account(k, opts.deleted ? { deletedAt: new Date() } : {});
  await prisma.profile.create({ data: { accountId: a.id, creatorRoles: ['dessinateur'], city: 'Lyon' } });
  const w = await prisma.work.create({
    data: { slug: slug(`w-${k}`), title: `PE-2 ${k}`, genre: 'Seinen', publishedAt: new Date(), audienceRating: opts.rating ?? 'Tous publics', complete: true, ...(opts.revoked ? { moderationStatus: 'hidden' as const } : {}), ...(opts.optOut ? { rightsOptOuts: ['espace_editeurs'] } : {}) },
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
    dbUnreachable('talents.integration');
    return;
  }
  const viewer = await account('viewer', { role: 'editor', verified: true });
  viewerId = viewer.id;
  otherEditorId = (await account('other-editor', { role: 'editor', verified: true })).id;
  const reader = await account('reader');
  await creator('normal', reader.id);
  const blockedByMe = await creator('blocked-by-me', reader.id);
  const blocksMe = await creator('blocks-me', reader.id);
  await creator('only-18', reader.id, { rating: '18+' });
  await creator('retired', reader.id, { retired: true });
  await creator('revoked', reader.id, { revoked: true }); // AD-4: a work revoked by the staff earns no radar credit
  await creator('tombstoned', reader.id, { deleted: true });
  await creator('opted-out', reader.id, { optOut: true }); // CS-11: its group withdrew « Visibilité dans l'espace éditeurs »
  await prisma.userBlock.create({ data: { blockerId: viewer.id, blockedId: blockedByMe.id, kind: 'block' } });
  await prisma.userBlock.create({ data: { blockerId: blocksMe.id, blockedId: viewer.id, kind: 'mute' } });
}, 30000);

afterAll(async () => {
  if (dbAvailable) {
    await prisma.shortlistEntry.deleteMany({ where: { OR: [{ editorId: { in: accountIds } }, { talentId: { in: accountIds } }] } });
    await prisma.userBlock.deleteMany({ where: { OR: [{ blockerId: { in: accountIds } }, { blockedId: { in: accountIds } }] } });
    await prisma.follow.deleteMany({ where: { OR: [{ followerId: { in: accountIds } }, { creatorId: { in: accountIds } }] } });
    await prisma.workCreator.deleteMany({ where: { workId: { in: workIds } } });
    await prisma.work.deleteMany({ where: { id: { in: workIds } } });
    await prisma.profile.deleteMany({ where: { accountId: { in: accountIds } } });
    await prisma.account.deleteMany({ where: { id: { in: accountIds } } });
  }
  await prisma.$disconnect();
});

it('returns only the normal creator: blocks (both directions), 18+ only, retired credit, tombstone and an editor-space opt-out (CS-11) are gated out', async () => {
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

describe('shortlist (PE-3)', () => {
  const run = (editor: string, scope: { shortlistOnly?: boolean } = {}) =>
    prisma.$queryRaw<{ slug: string; shortlisted: boolean }[]>(new TalentsService(prisma as never).buildQuery(editor, {}, 1, 100000, scope));
  const mine = (rows: { slug: string }[]) => rows.filter((t) => t.slug.startsWith(`pe2-${tag}-`)).map((t) => t.slug);

  it('refuses a gated talent, shortlists an eligible one idempotently, and keeps it private to the editor', async () => {
    if (!dbAvailable) return;
    const svc = new TalentsService(prisma as never);
    const byslug = async (k: string) => (await prisma.account.findFirstOrThrow({ where: { profileSlug: slug(k) } })).id;
    for (const k of ['blocked-by-me', 'blocks-me', 'only-18', 'retired', 'revoked', 'tombstoned', 'opted-out']) {
      await expect(svc.addToShortlist(viewerId, await byslug(k))).rejects.toThrow('Talent introuvable.');
    }
    const normal = await byslug('normal');
    await svc.addToShortlist(viewerId, normal);
    await svc.addToShortlist(viewerId, normal);
    expect(await prisma.shortlistEntry.count({ where: { editorId: viewerId, talentId: normal } })).toBe(1);
    expect(mine(await run(viewerId, { shortlistOnly: true }))).toEqual([slug('normal')]);
    expect((await run(viewerId)).find((t) => t.slug === slug('normal'))?.shortlisted).toBe(true);
    // another editor sees neither the entry nor the flag
    expect(mine(await run(otherEditorId, { shortlistOnly: true }))).toEqual([]);
    expect((await run(otherEditorId)).find((t) => t.slug === slug('normal'))?.shortlisted).toBe(false);
    // a block placed after the add drops the talent from the shortlist view
    await prisma.userBlock.create({ data: { blockerId: normal, blockedId: viewerId, kind: 'block' } });
    expect(mine(await run(viewerId, { shortlistOnly: true }))).toEqual([]);
    await svc.removeFromShortlist(viewerId, normal);
    expect(await prisma.shortlistEntry.count({ where: { editorId: viewerId } })).toBe(0);
  });
});

describe('editorial line (Task 33)', () => {
  it('stores the line in Profile.editorialTags, and the radar reads it before the profile tags', async () => {
    if (!dbAvailable) return;
    const svc = new TalentsService(prisma as never);
    const normal = (await prisma.account.findFirstOrThrow({ where: { profileSlug: slug('normal') } })).id;
    // The shortlist scope pins the page to this one creator (the dev DB holds others); its only work is a Seinen.
    await svc.addToShortlist(otherEditorId, normal);
    const score = async () => (await svc.list(otherEditorId, {}, 1, 50, { shortlistOnly: true })).items[0]?.editorialCompatibility;

    expect(await svc.setEditorialLine(otherEditorId, ['josei', 'Seinen'])).toEqual({ tags: ['Josei', 'Seinen'], profileTags: [] });
    expect((await prisma.profile.findUniqueOrThrow({ where: { accountId: otherEditorId } })).editorialTags).toEqual(['Josei', 'Seinen']);
    expect(await score()).toBe(50);

    await prisma.profile.update({ where: { accountId: otherEditorId }, data: { tags: ['Seinen'] } });
    await svc.setEditorialLine(otherEditorId, ['Josei']);
    expect(await score()).toBe(0); // the editorial line wins over the profile tags
    await svc.setEditorialLine(otherEditorId, []);
    expect(await svc.editorialLine(otherEditorId)).toEqual({ tags: [], profileTags: ['Seinen'] });
    expect(await score()).toBe(100); // empty line: the profile tags again
    await svc.removeFromShortlist(otherEditorId, normal);
  });
});
