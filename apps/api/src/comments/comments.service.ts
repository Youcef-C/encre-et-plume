import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  ANONYMIZED_DISPLAY_NAME,
  COMMENTS_PAGE_SIZE,
  type CommentDto,
  type CommentHeartResponse,
  type CommentsResponse,
  type CommentTargetType,
  type CreateCommentRequest,
  type ModerationAction,
  type ModerationResponse,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { BlocksService } from '../blocks/blocks.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AgeGateService } from '../age-gate/age-gate.service';
import { canRestoreItem, moderate, moderationViewer, staffLockedIds } from '../moderation/moderation';
import { assertMayAccessTarget, findCommentTarget, parentNotDeleted, type CommentTarget } from './comment-target';

const REPLIES_CAP = 500; // ponytail: replies of one page of threads fit; paginate per thread if it ever doesn't.
const SHOWN = { in: ['visible', 'hidden'] as ('visible' | 'hidden')[] }; // `deleted` (AD-5) is never read back

interface CommentRow {
  id: string;
  authorId: string;
  author: { displayName: string; profileSlug: string; avatar: string | null; deletedAt?: Date | null };
  body: string;
  status: string;
  heartCount: number;
  createdAt: Date;
  parentId?: string | null;
}
const AUTHOR = { select: { displayName: true, profileSlug: true, avatar: true, deletedAt: true } };

/**
 * PUB-2. Threads are two levels deep (comment, replies). A hidden comment (AD-5) keeps its slot but its
 * text never leaves the server; a deleted one is not read at all. Authors in a block pair with the viewer
 * (and the ones the viewer muted) are filtered out per viewer, never from a shared cache.
 */
@Injectable()
export class CommentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly blocks: BlocksService,
    private readonly notifications: NotificationsService,
    private readonly ageGate: AgeGateService,
  ) {}

  async list(
    viewerId: string | undefined,
    q: { targetType: CommentTargetType; targetId: string; cursor?: string },
    identityDegraded = false,
  ): Promise<CommentsResponse> {
    const target = await findCommentTarget(this.prisma, q.targetType, q.targetId);
    if (!target) throw new NotFoundException('Ce contenu est introuvable.');
    await assertMayAccessTarget(this.prisma, target, this.ageGate, viewerId, identityDegraded);

    const hiddenAuthors = viewerId ? [...(await this.blocks.hiddenAuthorIds(viewerId))] : [];
    // Authors in a block pair, muted, or erased (F-14 tombstones at once, erasure is async) are never shown.
    const on = { targetType: q.targetType, targetId: q.targetId, status: SHOWN, authorId: { notIn: hiddenAuthors }, author: { deletedAt: null } };

    // F-14: an erased author's top-level comment stays as a « Commentaire supprimé » placeholder while a
    // reply that would be shown hangs under it (others' replies are not silently deleted); alone, it goes.
    const { author: live, ...anyAuthor } = on;
    const top = (await this.prisma.comment.findMany({
      where: {
        ...anyAuthor,
        parentId: null,
        OR: [{ author: live }, { replies: { some: on } }],
        ...(q.cursor ? { id: { lt: q.cursor } } : {}),
      },
      orderBy: { id: 'desc' }, // UUIDv7: id order is creation order
      take: COMMENTS_PAGE_SIZE + 1,
      include: { author: AUTHOR },
    })) as CommentRow[];
    const more = top.length > COMMENTS_PAGE_SIZE;
    const page = more ? top.slice(0, COMMENTS_PAGE_SIZE) : top;

    const replies = page.length
      ? ((await this.prisma.comment.findMany({
          where: { ...on, parentId: { in: page.map((c) => c.id) } },
          orderBy: { id: 'asc' },
          take: REPLIES_CAP,
          include: { author: AUTHOR },
        })) as CommentRow[])
      : [];
    const total = await this.prisma.comment.count({ where: { ...on, ...parentNotDeleted } });

    const hearted = new Set<string>();
    if (viewerId && page.length) {
      const rows = await this.prisma.commentHeart.findMany({
        where: { accountId: viewerId, commentId: { in: [...page, ...replies].map((c) => c.id) } },
        select: { commentId: true },
      });
      rows.forEach((r) => hearted.add(r.commentId));
    }

    const viewer = await moderationViewer(this.prisma, viewerId, target.ownerIds);
    const hiddenIds = viewer.can ? [...page, ...replies].filter((c) => c.status === 'hidden').map((c) => c.id) : [];
    const locked = await staffLockedIds(this.prisma, 'comment', hiddenIds);
    const dto = (c: CommentRow) => ({ ...toDto(c, hearted.has(c.id)), canRestore: !c.author.deletedAt && c.status === 'hidden' && canRestoreItem(viewer, locked, c.id) });
    const items = page.map((c) => ({ ...dto(c), replies: replies.filter((r) => r.parentId === c.id).map(dto) }));
    return { items, total, nextCursor: more ? page[page.length - 1].id : null,
      allowComments: target.allowComments,
      canModerate: viewer.can,
    };
  }

  async create(authorId: string, dto: CreateCommentRequest, identityDegraded = false): Promise<CommentDto> {
    const body = dto.body.trim();
    if (!body) throw new BadRequestException('Le commentaire ne peut pas être vide.');
    const target = await findCommentTarget(this.prisma, dto.targetType, dto.targetId);
    if (!target) throw new NotFoundException('Ce contenu est introuvable.');
    await assertMayAccessTarget(this.prisma, target, this.ageGate, authorId, identityDegraded);
    if (!target.allowComments) throw new ForbiddenException('Les commentaires sont désactivés pour ce chapitre.');

    let parentAuthorId: string | null = null;
    if (dto.parentId) {
      const parent = await this.prisma.comment.findFirst({
        where: { id: dto.parentId, targetType: dto.targetType, targetId: dto.targetId, parentId: null, status: 'visible', author: { deletedAt: null } },
        select: { authorId: true },
      });
      if (!parent) throw new BadRequestException('Ce commentaire ne peut pas recevoir de réponse.');
      if (await this.blocks.isBlockedPair(authorId, parent.authorId)) throw new NotFoundException('Commentaire introuvable.');
      parentAuthorId = parent.authorId;
    }

    const row = (await this.prisma.comment.create({
      data: { targetType: dto.targetType, targetId: dto.targetId, authorId, body, parentId: dto.parentId ?? null },
      include: { author: AUTHOR },
    })) as CommentRow;

    await this.notify(authorId, row.author.displayName, parentAuthorId, target, row.id);
    return { ...toDto(row, false), replies: [] };
  }

  async heart(accountId: string, commentId: string, on: boolean): Promise<CommentHeartResponse> {
    const c = await this.prisma.comment.findFirst({
      where: { id: commentId, status: 'visible', author: { deletedAt: null }, ...parentNotDeleted },
      select: { authorId: true, targetType: true, targetId: true },
    });
    const target = c && (await findCommentTarget(this.prisma, c.targetType, c.targetId));
    if (!c || !target || (await this.blocks.isBlockedPair(accountId, c.authorId))) {
      throw new NotFoundException('Commentaire introuvable.');
    }
    await assertMayAccessTarget(this.prisma, target, this.ageGate, accountId);
    // The heart row and the counter move together, and only when the row really changed (idempotent).
    return this.prisma.$transaction(async (tx) => {
      const { count } = on
        ? await tx.commentHeart.createMany({ data: [{ commentId, accountId }], skipDuplicates: true })
        : await tx.commentHeart.deleteMany({ where: { commentId, accountId } });
      const select = { heartCount: true };
      const row = count
        ? await tx.comment.update({ where: { id: commentId }, data: { heartCount: { [on ? 'increment' : 'decrement']: 1 } }, select })
        : await tx.comment.findUniqueOrThrow({ where: { id: commentId }, select });
      return { heartCount: row.heartCount, viewerHearted: on };
    });
  }

  /** AD-5: hide, delete or restore. Staff, or an owner of the work the comment belongs to. */
  async moderate(actorId: string, id: string, action: ModerationAction): Promise<ModerationResponse> {
    const c = await this.prisma.comment.findUnique({ where: { id }, select: { targetType: true, targetId: true } });
    if (!c) throw new NotFoundException('Commentaire introuvable.');
    const target = await findCommentTarget(this.prisma, c.targetType, c.targetId);
    return moderate(this.prisma, 'comment', id, target?.ownerIds ?? [], actorId, action);
  }

  /** A reply tells the parent's author; a top-level comment tells the creators. Best-effort, never blocks the post. */
  private async notify(authorId: string, authorName: string, parentAuthorId: string | null, target: CommentTarget, commentId: string): Promise<void> {
    const recipients = (parentAuthorId ? [parentAuthorId] : target.ownerIds).filter((id) => id !== authorId);
    for (const recipientId of recipients) {
      try {
        if (await this.blocks.isBlockedPair(authorId, recipientId)) continue;
        await this.notifications.create({
          recipientId,
          type: 'comment',
          refId: commentId,
          sourceUserId: authorId,
          message: parentAuthorId ? `${authorName} a répondu à votre commentaire.` : null, // null: the default « a commenté votre œuvre »
        });
      } catch {
        /* best-effort */
      }
    }
  }
}

function toDto(c: CommentRow, viewerHearted: boolean): CommentDto {
  // Erasure is async (the tombstone lands later), so nothing of the person leaves, not even the live name.
  if (c.author.deletedAt) {
    return {
      id: c.id, authorId: '', authorName: ANONYMIZED_DISPLAY_NAME, authorSlug: '', authorAvatar: null,
      body: '', hidden: false, heartCount: 0, viewerHearted: false, createdAt: c.createdAt.toISOString(), replies: [], deleted: true,
    };
  }
  const hidden = c.status === 'hidden';
  return {
    id: c.id,
    authorId: c.authorId,
    authorName: c.author.displayName,
    authorSlug: c.author.profileSlug,
    authorAvatar: c.author.avatar,
    body: hidden ? '' : c.body,
    hidden,
    heartCount: c.heartCount,
    viewerHearted,
    createdAt: c.createdAt.toISOString(),
    replies: [],
  };
}
