import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { ModerationAction, ModerationResponse, ModerationStatus } from '@encre-et-plume/shared';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * AD-5: the one place a comment or a review changes moderation state. A soft delete only: the row stays
 * for the audit and `unhide` brings it back from hidden or deleted. Never a hard delete.
 */
export type ModerationKind = 'comment' | 'review';

const FROM: Record<ModerationAction, ModerationStatus[]> = { hide: ['visible'], unhide: ['hidden', 'deleted'], delete: ['visible', 'hidden'] };
const TO: Record<ModerationAction, ModerationStatus> = { hide: 'hidden', unhide: 'visible', delete: 'deleted' };
const STAFF = ['admin', 'maintainer'];

/** Role at action time, persisted on the audit row: the lock below never depends on today's role or on the account surviving. */
const isStaff = (role?: string | null) => !!role && STAFF.includes(role);

/** The state change and its audit row, inside the caller's transaction (a report decision shares it). */
export async function applyModeration(
  tx: Prisma.TransactionClient,
  kind: ModerationKind,
  id: string,
  action: ModerationAction,
  actorId: string,
  reportId: string | null = null,
): Promise<ModerationStatus> {
  const actor = await tx.account.findUnique({ where: { id: actorId }, select: { role: true } });
  const staff = isStaff(actor?.role);
  const args = { where: { id, status: { in: FROM[action] } }, data: { status: TO[action], moderatedById: actorId, moderatedAt: new Date() } };
  // The compatibility check and the write are one statement: a stale click or a race gets a 409, never a double write.
  const { count } = await (kind === 'comment' ? tx.comment.updateMany(args) : tx.review.updateMany(args));
  if (!count) throw new ConflictException("Ce contenu n'est plus dans un état compatible avec cette action.");
  // The staff lock is read AFTER the conditional write, which holds the row: a concurrent staff decision
  // is either already in the history or waits for this transaction. Throwing rolls the write back.
  if (!staff && (await staffLockedIds(tx, kind, [id])).has(id)) throw new ForbiddenException("Ce contenu a été modéré par l'équipe éditoriale.");
  await tx.moderationAction.create({ data: { targetType: kind, targetId: id, action, actorId, actorWasStaff: staff, reportId } });
  return TO[action];
}

/**
 * Staff-locked items: the latest audit row of the item is a hide or delete made by staff (a staff unhide
 * lifts the lock). Derived from the append-only history, never from the mutable last-moderator column.
 */
export async function staffLockedIds(prisma: Prisma.TransactionClient, kind: ModerationKind, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await prisma.moderationAction.findMany({
    where: { targetType: kind, targetId: { in: ids } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { targetId: true, action: true, actorWasStaff: true },
  });
  const seen = new Set<string>();
  const locked = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.targetId)) continue;
    seen.add(r.targetId);
    if (r.actorWasStaff && r.action !== 'unhide') locked.add(r.targetId);
  }
  return locked;
}

/** Staff, or an owner of the work the content belongs to. The role is read from the DB, never from the client. */
export async function moderationViewer(prisma: PrismaService, viewerId: string | undefined, ownerIds: string[]): Promise<{ can: boolean; staff: boolean }> {
  if (!viewerId) return { can: false, staff: false };
  const a = await prisma.account.findUnique({ where: { id: viewerId }, select: { role: true } });
  const staff = isStaff(a?.role);
  return { can: staff || (!!a && ownerIds.includes(viewerId)), staff };
}

/** Per-item « Rétablir »: the viewer may restore it (staff always, an owner unless staff moderated it). */
export const canRestoreItem = (viewer: { can: boolean; staff: boolean }, locked: Set<string>, id: string) => viewer.can && (viewer.staff || !locked.has(id));

/** PATCH /comments/:id and /reviews/:id. An owner can never undo or change what the editorial staff decided. */
export async function moderate(
  prisma: PrismaService,
  kind: ModerationKind,
  id: string,
  ownerIds: string[],
  actorId: string,
  action: ModerationAction,
): Promise<ModerationResponse> {
  const viewer = await moderationViewer(prisma, actorId, ownerIds);
  if (!viewer.can) throw new ForbiddenException('Vous ne pouvez pas modérer ce contenu.');
  // An owner never undoes or changes a staff decision: applyModeration checks the lock inside the transaction.
  const status = await prisma.$transaction((tx) => applyModeration(tx, kind, id, action, actorId));
  return { id, status };
}
