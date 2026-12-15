import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { ModerationAction, ModerationResponse, ModerationStatus } from '@encre-et-plume/shared';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * AD-5: the one place a comment or a review changes moderation state. A soft delete only: the row stays
 * for the audit and `unhide` brings it back from hidden or deleted. Never a hard delete.
 * AD-4: works and illustrations go through the same place: hide = revoke, unhide = restore, never delete.
 * MC-10: a reported message too: delete = remove (a tombstone for its participants, the row kept), unhide = restore.
 */
export type ModerationKind = 'comment' | 'review' | 'work' | 'illustration' | 'message';

const FROM: Record<ModerationAction, ModerationStatus[]> = { hide: ['visible'], unhide: ['hidden', 'deleted'], delete: ['visible', 'hidden'] };
const TO: Record<ModerationAction, ModerationStatus> = { hide: 'hidden', unhide: 'visible', delete: 'deleted' };
const STAFF = ['admin', 'maintainer'];

/** Role at action time, persisted on the audit row: the lock below never depends on today's role or on the account surviving. */
const isStaff = (role?: string | null) => !!role && STAFF.includes(role);

/** The compatibility check and the write are one statement: a stale click or a race gets a 409, never a double write. */
async function write(tx: Prisma.TransactionClient, kind: ModerationKind, id: string, action: ModerationAction, actorId: string, reportId: string | null): Promise<number> {
  if (kind === 'message') {
    // Never a hard delete: staff still read it (AD-11) for retention and the sender's appeal; the report is kept on the row.
    if (action === 'hide') throw new BadRequestException('Un message se retire, il ne se masque pas.');
    const args: Prisma.MessageUpdateManyArgs =
      action === 'delete'
        ? { where: { id, removedAt: null }, data: { removedAt: new Date(), removalReportId: reportId } }
        : { where: { id, removedAt: { not: null } }, data: { removedAt: null, removalReportId: null } };
    return (await tx.message.updateMany(args)).count;
  }
  if (kind === 'work' || kind === 'illustration') {
    // Revocation is reversible and never touches credits or earned revenue (CLAUDE.md): there is no delete.
    if (action === 'delete') throw new BadRequestException('Une œuvre ou une illustration se révoque, elle ne se supprime pas.');
    const hide = action === 'hide';
    // A draft is never revoked: only published content (restore stays possible whatever happened since).
    const where = hide ? { id, moderationStatus: 'visible' as const, publishedAt: { not: null } } : { id, moderationStatus: 'hidden' as const };
    const args = { where, data: { moderationStatus: hide ? ('hidden' as const) : ('visible' as const) } };
    return (kind === 'work' ? await tx.work.updateMany(args) : await tx.illustration.updateMany(args)).count;
  }
  const args = { where: { id, status: { in: FROM[action] } }, data: { status: TO[action], moderatedById: actorId, moderatedAt: new Date() } };
  return (kind === 'comment' ? await tx.comment.updateMany(args) : await tx.review.updateMany(args)).count;
}

/** The state change and its audit row, inside the caller's transaction (a report decision shares it). */
export async function applyModeration(
  tx: Prisma.TransactionClient,
  kind: ModerationKind,
  id: string,
  action: ModerationAction,
  actorId: string,
  { reportId = null, note = null, sanctionId = null }: { reportId?: string | null; note?: string | null; sanctionId?: string | null } = {},
): Promise<ModerationStatus> {
  const actor = await tx.account.findUnique({ where: { id: actorId }, select: { role: true } });
  const staff = isStaff(actor?.role);
  const written = await write(tx, kind, id, action, actorId, reportId);
  // The staff lock is read AFTER the conditional write, which holds the row: a concurrent staff decision
  // is either already in the history or waits for this transaction. Throwing rolls the write back. It
  // also wins over a state mismatch: an owner acting on staff-moderated content hears why (403, not 409).
  if (!staff && (await staffLockedIds(tx, kind, [id])).has(id)) throw new ForbiddenException("Ce contenu a été modéré par l'équipe éditoriale.");
  if (!written) throw new ConflictException("Ce contenu n'est plus dans un état compatible avec cette action.");
  await tx.moderationAction.create({ data: { targetType: kind, targetId: id, action, actorId, actorWasStaff: staff, reportId, note, ...(sanctionId ? { sanctionId } : {}) } });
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
export async function moderationViewer(prisma: Prisma.TransactionClient, viewerId: string | undefined, ownerIds: string[]): Promise<{ can: boolean; staff: boolean }> {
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
