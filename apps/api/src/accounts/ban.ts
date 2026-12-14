import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { BanContext } from '@encre-et-plume/shared';
import type { RedisService } from '../redis/redis.service';
import { REMEMBER_ME_MAX_AGE_S } from '../auth/session-epoch.constants';
import { applyModeration, type ModerationKind } from '../moderation/moderation';

export const BAN_NOTE = 'Compte banni';

export interface BanResult {
  sanctionId: string;
  email: string;
  displayName: string;
  /** Page cache slugs of the works the ban hid. */
  workSlugs: string[];
  hidden: number;
}

/** AD-6: bans and unbans are admin decisions; the role is read from the DB, never from the client. */
async function assertAdmin(tx: Prisma.TransactionClient, actorId: string): Promise<void> {
  const actor = await tx.account.findUnique({ where: { id: actorId }, select: { role: true } });
  if (actor?.role !== 'admin') throw new ForbiddenException('Seul un compte admin peut bannir ou débannir.');
}

/**
 * The ban, inside the caller's transaction (a report decision shares it, like applyModeration): the flag, the
 * append-only Sanction row, the content cascade (published works the person alone creates and their illustrations,
 * hidden through applyModeration so the visibility helper stays the one filter), then the Redis side: the
 * `banned:` flag and a session epoch that kills every existing JWT at once. Redis writes are strict and last,
 * so an outage rolls the ban back instead of leaving live sessions.
 * ponytail: a commit failure after the Redis writes leaves the flag set; an unban or a retry clears it.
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

  const works = await tx.work.findMany({
    where: {
      publishedAt: { not: null },
      moderationStatus: 'visible',
      creators: { some: { accountId: userId, retiredAt: null }, none: { accountId: { not: userId }, retiredAt: null } },
    },
    select: { id: true, slug: true },
  });
  const illustrations = await tx.illustration.findMany({ where: { artistId: userId, publishedAt: { not: null }, moderationStatus: 'visible' }, select: { id: true } });
  const hide = (kind: ModerationKind, id: string) => applyModeration(tx, kind, id, 'hide', actorId, { reportId: input.reportId ?? null, note: BAN_NOTE, sanctionId: sanction.id });
  for (const w of works) await hide('work', w.id);
  for (const i of illustrations) await hide('illustration', i.id);

  await redis.setOrThrow(`banned:${userId}`, '1');
  await redis.setOrThrow(`session-epoch-ms:${userId}`, String(Date.now()), REMEMBER_ME_MAX_AGE_S);
  return { sanctionId: sanction.id, email: target.email, displayName: target.displayName, workSlugs: works.map((w) => w.slug), hidden: works.length + illustrations.length };
}

/**
 * Lifts the active ban: the Sanction row is closed (never deleted), the flag cleared, and exactly the content the
 * ban hid comes back, unless something later decided otherwise (the latest moderation row of the item is not the
 * ban's hide: a separate revoke or restore wins).
 */
export async function applyUnban(
  tx: Prisma.TransactionClient,
  redis: Pick<RedisService, 'delOrThrow'>,
  actorId: string,
  userId: string,
  reason: string | null,
): Promise<Pick<BanResult, 'email' | 'displayName' | 'workSlugs'>> {
  await assertAdmin(tx, actorId);
  const target = await tx.account.findUnique({ where: { id: userId } });
  if (!target) throw new NotFoundException('Compte introuvable.');
  const closed = await tx.sanction.updateMany({ where: { userId, type: 'ban', liftedAt: null }, data: { liftedById: actorId, liftedAt: new Date(), liftReason: reason } });
  if (!closed.count) throw new ConflictException("Ce compte n'est pas banni.");
  await tx.account.update({ where: { id: userId }, data: { bannedAt: null } });

  const sanction = await tx.sanction.findFirst({ where: { userId, type: 'ban' }, orderBy: [{ startsAt: 'desc' }, { id: 'desc' }], select: { id: true } });
  const hides = await tx.moderationAction.findMany({ where: { sanctionId: sanction?.id, action: 'hide' }, select: { id: true, targetType: true, targetId: true } });
  const workSlugs: string[] = [];
  for (const h of hides) {
    const latest = await tx.moderationAction.findFirst({ where: { targetType: h.targetType, targetId: h.targetId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } });
    if (latest?.id !== h.id) continue;
    await applyModeration(tx, h.targetType as ModerationKind, h.targetId, 'unhide', actorId, { note: 'Compte rétabli', sanctionId: sanction?.id });
    if (h.targetType === 'work') {
      const w = await tx.work.findUnique({ where: { id: h.targetId }, select: { slug: true } });
      if (w) workSlugs.push(w.slug);
    }
  }
  await redis.delOrThrow(`banned:${userId}`);
  return { email: target.email, displayName: target.displayName, workSlugs };
}
