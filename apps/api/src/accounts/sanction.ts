import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SUSPENSION_DURATIONS, type BanContext } from '@encre-et-plume/shared';
import type { RedisService } from '../redis/redis.service';
import type { PrismaService } from '../prisma/prisma.service';

/** AD-13: `suspended:<id>` = the end of the active suspension (ms), TTL = the time left, so it expires by itself. */
export const suspendedKey = (id: string) => `suspended:${id}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Active = not lifted and not ended (a warning has no end: active until lifted). */
export const activeSanction = (now = new Date()): Prisma.SanctionWhereInput => ({ liftedAt: null, OR: [{ endsAt: null }, { endsAt: { gt: now } }] });
export const isActive = (s: { liftedAt: Date | null; endsAt: Date | null }, now = new Date()) => !s.liftedAt && (!s.endsAt || s.endsAt > now);

export interface SanctionResult {
  sanctionId: string;
  userId: string;
  type: 'warning' | 'suspension';
  email: string;
  displayName: string;
  endsAt: Date | null;
}

/**
 * THE one target check for every staff action on a sanction (issue, lift, appeal decision): nobody acts on
 * their own account or their own case, a maintainer acts on members and editors only (utilisateur, editor),
 * staff accounts are an admin matter. Roles come from the DB, never from the client.
 */
export function assertMayAct(actor: { id: string; role: string }, target: { id: string; role: string }): void {
  if (actor.id === target.id) throw new ForbiddenException('Vous ne pouvez pas traiter une sanction ou un appel qui vous concerne.');
  if (actor.role === 'maintainer' && target.role !== 'utilisateur' && target.role !== 'editor') throw new ForbiddenException("Seul un compte admin peut traiter un compte de l'équipe.");
}

/** Staff who may issue the lower levels (a ban stays admin only, ban.ts). The role is read from the DB, never from the client. */
export async function staffRole(tx: Prisma.TransactionClient, actorId: string): Promise<'admin' | 'maintainer'> {
  const a = await tx.account.findUnique({ where: { id: actorId }, select: { role: true } });
  if (a?.role !== 'admin' && a?.role !== 'maintainer') throw new ForbiddenException("Seule l'équipe de modération peut sanctionner.");
  return a.role;
}

export async function setSuspensionFlag(redis: Pick<RedisService, 'setOrThrow'>, userId: string, endsAt: Date): Promise<void> {
  const ttl = Math.ceil((endsAt.getTime() - Date.now()) / 1000);
  if (ttl > 0) await redis.setOrThrow(suspendedKey(userId), String(endsAt.getTime()), ttl);
}

/**
 * A warning or a temporary suspension, inside the caller's transaction (a report decision shares it, like applyBan).
 * Suspension = read-only sign-in: the Redis flag (written LAST, strict) makes SessionGuard refuse every write until
 * the end date, then it expires on its own. A warning only records and notifies.
 */
export async function applyTemporary(
  tx: Prisma.TransactionClient,
  redis: Pick<RedisService, 'setOrThrow'>,
  actorId: string,
  userId: string,
  input: { type: 'warning' | 'suspension'; reason: string; durationHours?: number; sourceContext?: BanContext; sourceId?: string; reportId?: string | null },
): Promise<SanctionResult> {
  const role = await staffRole(tx, actorId);
  const target = await tx.account.findUnique({ where: { id: userId } });
  if (!target || target.deletedAt) throw new NotFoundException('Compte introuvable.');
  if (target.bannedAt) throw new ConflictException('Ce compte est déjà banni.');
  assertMayAct({ id: actorId, role }, { id: userId, role: target.role });
  // An admin cannot be suspended (a read-only admin could no longer lift anything).
  if (input.type === 'suspension' && target.role === 'admin') throw new BadRequestException('Un compte admin ne peut pas être suspendu : avertissez-le ou bannissez-le.');

  let endsAt: Date | null = null;
  if (input.type === 'suspension') {
    if (!input.durationHours || !(SUSPENSION_DURATIONS as readonly number[]).includes(input.durationHours)) throw new BadRequestException('Choisissez la durée de la suspension.');
    // Row lock (transaction-scoped, PgBouncer-safe): two concurrent suspensions cannot both pass.
    await tx.$queryRaw`SELECT id FROM "Account" WHERE id = ${userId}::uuid FOR UPDATE`;
    const running = await tx.sanction.findFirst({ where: { userId, type: 'suspension', ...activeSanction() }, select: { id: true } });
    if (running) throw new ConflictException('Ce compte est déjà suspendu.');
    endsAt = new Date(Date.now() + input.durationHours * 3_600_000);
  }
  const s = await tx.sanction.create({
    data: { userId, type: input.type, reason: input.reason, sourceContext: input.sourceContext ?? null, sourceId: input.sourceId ?? null, endsAt, actorId, reportId: input.reportId ?? null },
  });
  if (endsAt) await setSuspensionFlag(redis, userId, endsAt); // last step
  return { sanctionId: s.id, userId, type: input.type, email: target.email, displayName: target.displayName, endsAt };
}

/**
 * Early lift of a warning or a suspension: the row is closed (never deleted), a pending appeal on it is closed as
 * lifted with the same motif, the suspension flag is cleared last.
 */
export async function applyLiftTemporary(
  tx: Prisma.TransactionClient,
  redis: Pick<RedisService, 'delOrThrow'>,
  actorId: string,
  sanctionId: string,
  reason: string,
): Promise<{ email: string; displayName: string; type: string }> {
  const role = await staffRole(tx, actorId);
  const s = await tx.sanction.findUnique({ where: { id: sanctionId }, include: { user: true } });
  if (!s || !s.user) throw new NotFoundException('Sanction introuvable.');
  assertMayAct({ id: actorId, role }, s.user);
  if (s.type === 'ban') throw new BadRequestException('Un bannissement se lève par le compte (admin).');
  const closed = await tx.sanction.updateMany({ where: { id: sanctionId, ...activeSanction() }, data: { liftedById: actorId, liftedAt: new Date(), liftReason: reason } });
  if (!closed.count) throw new ConflictException("Cette sanction n'est plus active.");
  await closePendingAppeal(tx, sanctionId, actorId, reason);
  if (s.type === 'suspension') await redis.delOrThrow(suspendedKey(s.user.id));
  return { email: s.user.email, displayName: s.user.displayName, type: s.type };
}

/** A lifted sanction makes its pending appeal moot: it closes as « lifted » with the staff motif. */
export async function closePendingAppeal(tx: Prisma.TransactionClient, sanctionId: string, actorId: string, note: string): Promise<void> {
  await tx.appeal.updateMany({ where: { sanctionId, status: 'pending' }, data: { status: 'lifted', decidedById: actorId, decisionNote: note, decidedAt: new Date() } });
}

/** After a rejected transaction: the flag is written inside it, so make Redis match the database again (the nightly sweep is the backstop). */
export async function syncSuspensionFlag(prisma: Pick<PrismaService, 'sanction'>, redis: Pick<RedisService, 'setOrThrow' | 'delOrThrow'>, userId: string): Promise<void> {
  try {
    const s = await prisma.sanction.findFirst({ where: { userId, type: 'suspension', ...activeSanction() }, orderBy: { endsAt: 'desc' }, select: { endsAt: true } });
    if (s?.endsAt) await setSuspensionFlag(redis, userId, s.endsAt);
    else await redis.delOrThrow(suspendedKey(userId));
  } catch {
    /* the reconciliation sweep fixes it */
  }
}

/** Nightly sweep: flag every running suspension, drop orphan flags (Redis eviction, DB restores, a failed commit). Returns the corrections. */
export async function reconcileSuspensionFlags(prisma: Pick<PrismaService, 'sanction'>, redis: Pick<RedisService, 'setOrThrow' | 'delOrThrow' | 'scanKeys'>): Promise<number> {
  const live = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const page = await prisma.sanction.findMany({ where: { type: 'suspension', userId: { not: null }, ...activeSanction() }, orderBy: { id: 'asc' }, take: 1000, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), select: { id: true, userId: true, endsAt: true } });
    for (const s of page) {
      live.add(s.userId!);
      await setSuspensionFlag(redis, s.userId!, s.endsAt!);
    }
    if (page.length < 1000) break;
    cursor = page[page.length - 1].id;
  }
  let fixed = 0;
  for (const k of await redis.scanKeys('suspended:*')) {
    const id = k.slice('suspended:'.length);
    if (!UUID.test(id) || live.has(id)) continue;
    // Re-read before deleting: a suspension committed since the page scan above keeps its flag.
    const s = await prisma.sanction.findFirst({ where: { userId: id, type: 'suspension', ...activeSanction() }, select: { endsAt: true } });
    if (s?.endsAt) await setSuspensionFlag(redis, id, s.endsAt);
    else {
      await redis.delOrThrow(k);
      fixed++;
    }
  }
  return fixed;
}
