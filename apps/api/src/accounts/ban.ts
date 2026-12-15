import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { BanContext } from '@encre-et-plume/shared';
import type { RedisService } from '../redis/redis.service';
import type { PrismaService } from '../prisma/prisma.service';
import { REMEMBER_ME_MAX_AGE_S } from '../auth/session-epoch.constants';
import { closePendingAppeal } from './sanction';
import { allowEmailsOf, denyEmail } from './email-denylist';

export const BAN_NOTE = 'Compte banni';
export const UNBAN_NOTE = 'Compte rétabli';

/** What a ban hid or an unban restored, by kind, and the work pages whose cached review block changed. */
export interface Touched {
  work: string[];
  illustration: string[];
  comment: string[];
  review: string[];
  reviewSlugs: string[];
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const none = (): Touched => ({ work: [], illustration: [], comment: [], review: [], reviewSlugs: [] });

export interface BanResult {
  sanctionId: string;
  email: string;
  displayName: string;
  touched: Touched;
}

/** Explicit timeout for the interactive transaction (Prisma's default is 5 s); the work inside is set-based. */
export const BAN_TX_OPTIONS = { timeout: 20_000 } as const;

/** AD-6: bans and unbans are admin decisions; the role is read from the DB, never from the client. */
async function assertAdmin(tx: Prisma.TransactionClient, actorId: string): Promise<void> {
  const actor = await tx.account.findUnique({ where: { id: actorId }, select: { role: true } });
  if (actor?.role !== 'admin') throw new ForbiddenException('Seul un compte admin peut bannir ou débannir.');
}

type Kind = 'work' | 'illustration' | 'comment' | 'review';
const TABLE: Record<Kind, string> = { work: 'Work', illustration: 'Illustration', comment: 'Comment', review: 'Review' };
const isContent = (k: Kind) => k === 'work' || k === 'illustration';

/**
 * Set-based state change (one statement per kind, never a loop): returns the ids that REALLY changed, so the
 * audit rows never claim a row a concurrent decision had already moved. Same states as moderation.ts: a work or an
 * illustration is revoked only when published, a comment or a review is hidden from visible (and restored from hidden).
 */
async function flip(tx: Prisma.TransactionClient, kind: Kind, ids: string[], hide: boolean, actorId: string): Promise<string[]> {
  if (!ids.length) return [];
  const t = Prisma.raw(`"${TABLE[kind]}"`);
  const list = Prisma.sql`id = ANY(${ids}::uuid[])`;
  let rows: { id: string }[];
  if (isContent(kind)) {
    const [to, from] = hide ? ['hidden', 'visible'] : ['visible', 'hidden'];
    const published = hide ? Prisma.sql`AND "publishedAt" IS NOT NULL` : Prisma.empty;
    rows = await tx.$queryRaw`UPDATE ${t} SET "moderationStatus" = ${Prisma.raw(`'${to}'`)} WHERE ${list} AND "moderationStatus" = ${Prisma.raw(`'${from}'`)} ${published} RETURNING id`;
  } else {
    const [to, from] = hide ? ['hidden', 'visible'] : ['visible', 'hidden'];
    rows = await tx.$queryRaw`UPDATE ${t} SET status = ${Prisma.raw(`'${to}'`)}, "moderatedById" = ${actorId}::uuid, "moderatedAt" = ${new Date()} WHERE ${list} AND status = ${Prisma.raw(`'${from}'`)} RETURNING id`;
  }
  return rows.map((r) => r.id);
}

async function audit(tx: Prisma.TransactionClient, kind: Kind, ids: string[], action: 'hide' | 'unhide', actorId: string, sanctionId: string, reportId: string | null, note: string) {
  if (!ids.length) return;
  await tx.moderationAction.createMany({ data: ids.map((targetId) => ({ targetType: kind, targetId, action, actorId, actorWasStaff: true, reportId, note, sanctionId })) });
}

/**
 * The ban, inside the caller's transaction (a report decision shares it, like applyModeration): the flag, the
 * append-only Sanction row, the content cascade (published works the person alone creates, their illustrations,
 * comments and reviews: set-based, audited with the sanction id so the unban restores exactly these), and LAST the
 * Redis side: the `banned:` flag and a session epoch that kills every existing JWT. Redis writes are strict, so an
 * outage rolls the ban back instead of leaving live sessions; callers must keep this the final step of their
 * transaction and reconcile the flag with `syncBanFlag` if the commit then fails.
 */
export async function applyBan(
  tx: Prisma.TransactionClient,
  redis: Pick<RedisService, 'setOrThrow'>,
  actorId: string,
  userId: string,
  input: { reason: string; sourceContext?: BanContext; sourceId?: string; confirmAdmin?: boolean; reportId?: string | null },
): Promise<BanResult> {
  await assertAdmin(tx, actorId);
  if (userId === actorId) throw new BadRequestException('Vous ne pouvez pas vous bannir vous-même.');
  const target = await tx.account.findUnique({ where: { id: userId } });
  if (!target || target.deletedAt) throw new NotFoundException('Compte introuvable.');
  if (target.bannedAt) throw new ConflictException('Ce compte est déjà banni.');
  if (target.role === 'admin') {
    if (!input.confirmAdmin) throw new BadRequestException('Bannir un compte admin demande une confirmation explicite.');
    // Locked FOR UPDATE (transaction-scoped, PgBouncer-safe): two concurrent bans cannot both pass.
    const admins = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Account" WHERE role = 'admin' AND "deletedAt" IS NULL AND "bannedAt" IS NULL FOR UPDATE`;
    if (admins.length <= 1) throw new ConflictException('Impossible de bannir le dernier compte admin.');
  }

  const now = new Date();
  const { count } = await tx.account.updateMany({ where: { id: userId, bannedAt: null }, data: { bannedAt: now } });
  if (!count) throw new ConflictException('Ce compte est déjà banni.');
  const sanction = await tx.sanction.create({
    data: { userId, type: 'ban', reason: input.reason, sourceContext: input.sourceContext ?? null, sourceId: input.sourceId ?? null, startsAt: now, actorId, reportId: input.reportId ?? null },
  });
  await denyEmail(tx, userId, target.email); // owner 2026-12-15: no re-signup with this address, even after an erasure

  const reportId = input.reportId ?? null;
  const candidates = {
    work: (await tx.work.findMany({
      where: { publishedAt: { not: null }, moderationStatus: 'visible', creators: { some: { accountId: userId, retiredAt: null }, none: { accountId: { not: userId }, retiredAt: null } } },
      select: { id: true },
    })).map((w) => w.id),
    illustration: (await tx.illustration.findMany({ where: { artistId: userId, publishedAt: { not: null }, moderationStatus: 'visible' }, select: { id: true } })).map((i) => i.id),
    comment: (await tx.comment.findMany({ where: { authorId: userId, status: 'visible' }, select: { id: true } })).map((c) => c.id),
    review: (await tx.review.findMany({ where: { authorId: userId, status: 'visible' }, select: { id: true, work: { select: { slug: true } } } })),
  };
  const touched = none();
  for (const kind of ['work', 'illustration', 'comment'] as const) {
    touched[kind] = await flip(tx, kind, candidates[kind], true, actorId);
    await audit(tx, kind, touched[kind], 'hide', actorId, sanction.id, reportId, BAN_NOTE);
  }
  touched.review = await flip(tx, 'review', candidates.review.map((r) => r.id), true, actorId);
  await audit(tx, 'review', touched.review, 'hide', actorId, sanction.id, reportId, BAN_NOTE);
  touched.reviewSlugs = [...new Set(candidates.review.filter((r) => touched.review.includes(r.id)).map((r) => r.work.slug))];

  // Last step: if anything above threw, no flag was written.
  await redis.setOrThrow(`banned:${userId}`, '1');
  await redis.setOrThrow(`session-epoch-ms:${userId}`, String(Date.now()), REMEMBER_ME_MAX_AGE_S);
  return { sanctionId: sanction.id, email: target.email, displayName: target.displayName, touched };
}

/**
 * Lifts the active ban: the Sanction row is closed (never deleted), the flag cleared, and exactly the content the
 * ban hid comes back, unless something later decided otherwise (the latest moderation row of the item is not the
 * ban's hide: a separate revoke or restore wins). Set-based; the flag deletion is the last step.
 */
export async function applyUnban(
  tx: Prisma.TransactionClient,
  redis: Pick<RedisService, 'delOrThrow'>,
  actorId: string,
  userId: string,
  reason: string | null,
): Promise<Pick<BanResult, 'email' | 'displayName' | 'touched'>> {
  await assertAdmin(tx, actorId);
  const target = await tx.account.findUnique({ where: { id: userId } });
  if (!target) throw new NotFoundException('Compte introuvable.');
  const sanction = await tx.sanction.findFirst({ where: { userId, type: 'ban', liftedAt: null }, select: { id: true } });
  if (!sanction) throw new ConflictException("Ce compte n'est pas banni.");
  const closed = await tx.sanction.updateMany({ where: { id: sanction.id, liftedAt: null }, data: { liftedById: actorId, liftedAt: new Date(), liftReason: reason } });
  if (!closed.count) throw new ConflictException("Ce compte n'est pas banni.");
  await tx.account.update({ where: { id: userId }, data: { bannedAt: null } });
  await closePendingAppeal(tx, sanction.id, actorId, reason ?? 'Compte rétabli'); // AD-13: the appeal is moot once the ban is lifted
  await allowEmailsOf(tx, userId); // the address may sign up again (an appeal lifted for a ban lands here too)

  const hides = await tx.moderationAction.findMany({ where: { sanctionId: sanction.id, action: 'hide' }, select: { id: true, targetType: true, targetId: true } });
  const touched = none();
  for (const kind of ['work', 'illustration', 'comment', 'review'] as const) {
    const mine = hides.filter((h) => h.targetType === kind);
    if (!mine.length) continue;
    // Only items whose latest moderation row is still this ban's hide.
    const latest = await tx.moderationAction.findMany({
      where: { targetType: kind, targetId: { in: mine.map((h) => h.targetId) } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      distinct: ['targetId'],
      select: { id: true, targetId: true },
    });
    const own = new Set(mine.map((h) => h.id));
    const ids = latest.filter((l) => own.has(l.id)).map((l) => l.targetId);
    touched[kind] = await flip(tx, kind, ids, false, actorId);
    await audit(tx, kind, touched[kind], 'unhide', actorId, sanction.id, null, UNBAN_NOTE);
  }
  if (touched.review.length) {
    const rows = await tx.review.findMany({ where: { id: { in: touched.review } }, select: { work: { select: { slug: true } } } });
    touched.reviewSlugs = [...new Set(rows.map((r) => r.work.slug))];
  }
  await redis.delOrThrow(`banned:${userId}`);
  return { email: target.email, displayName: target.displayName, touched };
}

/**
 * After a REJECTED ban or unban transaction: make the Redis flag match the database again (the flag is written
 * inside the transaction, so a failed commit can leave it wrong). Best-effort; the nightly sweep is the backstop.
 */
export async function syncBanFlag(prisma: Pick<PrismaService, 'account'>, redis: Pick<RedisService, 'setOrThrow' | 'delOrThrow'>, userId: string): Promise<void> {
  try {
    const a = await prisma.account.findUnique({ where: { id: userId }, select: { bannedAt: true } });
    if (a?.bannedAt) await redis.setOrThrow(`banned:${userId}`, '1');
    else await redis.delOrThrow(`banned:${userId}`);
  } catch {
    /* the reconciliation sweep fixes it */
  }
}

/** Nightly reconciliation (also covers Redis eviction and DB restores): flag every banned account, drop orphan flags. Returns the number of orphan flags dropped; a Redis error throws. */
export async function reconcileBanFlags(prisma: Pick<PrismaService, 'account'>, redis: Pick<RedisService, 'setOrThrow' | 'delOrThrow' | 'scanKeys'>): Promise<number> {
  let fixed = 0;
  let cursor: string | undefined;
  for (;;) {
    const page = await prisma.account.findMany({ where: { bannedAt: { not: null } }, orderBy: { id: 'asc' }, take: 1000, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), select: { id: true } });
    for (const a of page) await redis.setOrThrow(`banned:${a.id}`, '1');
    if (page.length < 1000) break;
    cursor = page[page.length - 1].id;
  }
  const keys = (await redis.scanKeys('banned:*')).filter((k) => UUID.test(k.slice('banned:'.length)));
  for (let i = 0; i < keys.length; i += 500) {
    const chunk = keys.slice(i, i + 500);
    const live = new Set((await prisma.account.findMany({ where: { id: { in: chunk.map((k) => k.slice('banned:'.length)) }, bannedAt: { not: null } }, select: { id: true } })).map((a) => a.id));
    for (const k of chunk) {
      const id = k.slice('banned:'.length);
      if (live.has(id)) continue;
      // Re-read before deleting: a ban committed since the scan above keeps its flag. Strict ops (not syncBanFlag,
      // which swallows): a Redis error fails the sweep so the gc reports it. Only a dropped flag counts as a fix.
      const a = await prisma.account.findUnique({ where: { id }, select: { bannedAt: true } });
      if (a?.bannedAt) await redis.setOrThrow(k, '1');
      else {
        await redis.delOrThrow(k);
        fixed++;
      }
    }
  }
  return fixed;
}
