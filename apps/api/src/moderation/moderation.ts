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

/** The state change and its audit row, inside the caller's transaction (a report decision shares it). */
export async function applyModeration(
  tx: Prisma.TransactionClient,
  kind: ModerationKind,
  id: string,
  action: ModerationAction,
  actorId: string,
  reportId: string | null = null,
): Promise<ModerationStatus> {
  const args = { where: { id, status: { in: FROM[action] } }, data: { status: TO[action], moderatedById: actorId, moderatedAt: new Date() } };
  // The compatibility check and the write are one statement: a stale click or a race gets a 409, never a double write.
  const { count } = await (kind === 'comment' ? tx.comment.updateMany(args) : tx.review.updateMany(args));
  if (!count) throw new ConflictException("Ce contenu n'est plus dans un état compatible avec cette action.");
  await tx.moderationAction.create({ data: { targetType: kind, targetId: id, action, actorId, reportId } });
  return TO[action];
}

/** Staff, or an owner of the work the content belongs to. The role is read from the DB, never from the client. */
export async function canModerate(prisma: PrismaService, viewerId: string | undefined, ownerIds: string[]): Promise<boolean> {
  if (!viewerId) return false;
  const a = await prisma.account.findUnique({ where: { id: viewerId }, select: { role: true } });
  return !!a && (STAFF.includes(a.role) || ownerIds.includes(viewerId));
}

/**
 * PATCH /comments/:id and /reviews/:id. `row` is the target as loaded (status + the role of whoever last
 * moderated it); an owner can never undo or change what the editorial staff decided.
 */
export async function moderate(
  prisma: PrismaService,
  kind: ModerationKind,
  id: string,
  row: { moderatedBy: { role: string } | null },
  ownerIds: string[],
  actorId: string,
  action: ModerationAction,
): Promise<ModerationResponse> {
  const account = await prisma.account.findUnique({ where: { id: actorId }, select: { role: true } });
  if (!account || !STAFF.includes(account.role)) {
    if (!ownerIds.includes(actorId)) throw new ForbiddenException('Vous ne pouvez pas modérer ce contenu.');
    if (row.moderatedBy && STAFF.includes(row.moderatedBy.role)) throw new ForbiddenException("Ce contenu a été modéré par l'équipe éditoriale.");
  }
  const status = await prisma.$transaction((tx) => applyModeration(tx, kind, id, action, actorId));
  return { id, status };
}
