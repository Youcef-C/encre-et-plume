import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AUDIENCE_RATING_18PLUS, REVIEWS_PAGE_SIZE, type ProfileReviewsResponse, type ModerationAction, type ModerationResponse, type CreateReviewRequest, type CreateReviewResponse, type ReviewAggregates, type ReviewDto, type ReviewsResponse } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { BlocksService } from '../blocks/blocks.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AgeGateService } from '../age-gate/age-gate.service';
import { canRestoreItem, moderate, moderationViewer, staffLockedIds } from '../moderation/moderation';
import { RedisService } from '../redis/redis.service';
import { assertMayAccessTarget, findCommentTarget, type CommentTarget } from '../comments/comment-target';
import { PUBLIC_CONTENT } from '../moderation/visibility';

interface ReviewRow {
  id: string;
  authorId: string | null;
  authorName: string;
  author?: { displayName: string; profileSlug: string } | null;
  storyRating: number;
  artRating: number;
  text: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}
const AUTHOR = { select: { displayName: true, profileSlug: true } };
// Erased authors (F-14 tombstones, erasure is async) are never served; null-author rows are seed fixtures.
const shown = (hiddenAuthors: string[] = []) => [{ authorId: null }, { authorId: { notIn: hiddenAuthors }, author: { deletedAt: null } }];

/**
 * PUB-3. One review per person per work (upsert). A hidden review (AD-5) keeps its slot with its text
 * blanked server-side, a deleted one is never read back; aggregates count the visible ones only. Block
 * pairs and mutes are filtered per viewer, never from a shared cache.
 */
@Injectable()
export class ReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly blocks: BlocksService,
    private readonly notifications: NotificationsService,
    private readonly ageGate: AgeGateService,
    private readonly redis: RedisService,
  ) {}

  /** The public work as a comment target (published, creators), after the age gate and the block-pair 404. */
  private async gate(workId: string, viewerId: string | undefined, identityDegraded: boolean): Promise<CommentTarget> {
    const target = await findCommentTarget(this.prisma, 'work', workId);
    if (!target) throw new NotFoundException('Œuvre introuvable');
    await assertMayAccessTarget(this.prisma, target, this.ageGate, viewerId, identityDegraded);
    if (viewerId && (await this.blocks.hiddenContent(viewerId))?.workIds.has(workId)) throw new NotFoundException('Œuvre introuvable');
    return target;
  }

  async list(viewerId: string | undefined, workId: string, cursor: string | undefined, identityDegraded = false): Promise<ReviewsResponse> {
    const target = await this.gate(workId, viewerId, identityDegraded);
    const hiddenAuthors = viewerId ? [...(await this.blocks.hiddenAuthorIds(viewerId))] : [];
    const rows = (await this.prisma.review.findMany({
      where: { workId, status: { in: ['visible', 'hidden'] }, OR: shown(hiddenAuthors), ...(cursor ? { id: { lt: cursor } } : {}) },
      orderBy: { id: 'desc' }, // UUIDv7: id order is creation order
      take: REVIEWS_PAGE_SIZE + 1,
      include: { author: AUTHOR },
    })) as ReviewRow[];
    const more = rows.length > REVIEWS_PAGE_SIZE;
    const page = more ? rows.slice(0, REVIEWS_PAGE_SIZE) : rows;
    const mine = viewerId
      ? ((await this.prisma.review.findFirst({ where: { workId, authorId: viewerId, status: { in: ['visible', 'hidden'] } }, include: { author: AUTHOR } })) as ReviewRow | null)
      : null;
    const viewer = await moderationViewer(this.prisma, viewerId, target.ownerIds);
    const hiddenIds = viewer.can ? [...page, ...(mine ? [mine] : [])].filter((r) => r.status === 'hidden').map((r) => r.id) : [];
    const locked = await staffLockedIds(this.prisma, 'review', hiddenIds);
    const dto = (r: ReviewRow) => ({ ...toDto(r), canRestore: r.status === 'hidden' && canRestoreItem(viewer, locked, r.id) });
    return { ...(await this.aggregates(workId)), reviews: page.map(dto), nextCursor: more ? page[page.length - 1].id : null, mine: mine && dto(mine), canModerate: viewer.can };
  }

  /**
   * F-3 / PUB-3: the profile « Avis » tab, the person's own visible reviews on public works, newest first. 18+ works
   * only for a member the age gate lets through (a visitor gets no interstitial here, a degraded identity none at all);
   * a viewer who blocked or muted the person sees none, a blocked pair's works are left out (MC-10).
   */
  async byAuthor(slug: string, viewerId: string | undefined, cursor: string | undefined, identityDegraded = false): Promise<ProfileReviewsResponse> {
    const person = await this.prisma.account.findFirst({ where: { profileSlug: slug, deletedAt: null, bannedAt: null }, select: { id: true } });
    if (!person) throw new NotFoundException('Profil introuvable.');
    const other = viewerId && viewerId !== person.id ? viewerId : undefined;
    if (other && (await this.blocks.hiddenAuthorIds(other)).has(person.id)) return { items: [], nextCursor: null };
    const hc = other ? await this.blocks.hiddenContent(other) : null;
    const adult = viewerId ? await this.ageGate.assertMayView18Plus(viewerId, identityDegraded).then(() => true, () => false) : false;
    const rows = await this.prisma.review.findMany({
      where: {
        authorId: person.id,
        status: 'visible',
        work: { ...PUBLIC_CONTENT, ...(adult ? {} : { audienceRating: { not: AUDIENCE_RATING_18PLUS } }) },
        ...(hc?.workIds.size ? { workId: { notIn: [...hc.workIds] } } : {}),
        ...(cursor ? { id: { lt: cursor } } : {}),
      },
      orderBy: { id: 'desc' }, // UUIDv7: id order is creation order
      take: REVIEWS_PAGE_SIZE + 1,
      select: { id: true, storyRating: true, artRating: true, text: true, createdAt: true, work: { select: { slug: true, title: true } } },
    });
    const more = rows.length > REVIEWS_PAGE_SIZE;
    const page = more ? rows.slice(0, REVIEWS_PAGE_SIZE) : rows;
    return {
      items: page.map((r) => ({ id: r.id, work: r.work, storyRating: r.storyRating, artRating: r.artRating, text: r.text, createdAt: r.createdAt.toISOString() })),
      nextCursor: more ? page[page.length - 1].id : null,
    };
  }

  async upsert(authorId: string, workId: string, dto: CreateReviewRequest, identityDegraded = false): Promise<CreateReviewResponse> {
    const target = await this.gate(workId, authorId, identityDegraded);
    if (target.ownerIds.includes(authorId)) throw new ForbiddenException('Vous ne pouvez pas noter votre propre œuvre.');
    const account = await this.prisma.account.findUnique({ where: { id: authorId }, select: { displayName: true } });
    const data = { storyRating: dto.storyRating, artRating: dto.artRating, text: dto.text.trim() };
    // The state check and the write are one statement: a review hidden or deleted meanwhile is never rewritten (AD-5).
    const updated = await this.prisma.review.updateMany({ where: { workId, authorId, status: 'visible' }, data });
    let created = false;
    if (!updated.count) {
      try {
        await this.prisma.review.create({ data: { workId, authorId, authorName: account?.displayName ?? '', ...data } });
        created = true;
      } catch (e) {
        // The pair exists but is not visible (moderated), or a double submit lost the race on the unique pair.
        if ((e as { code?: string }).code !== 'P2002') throw e;
        const again = await this.prisma.review.updateMany({ where: { workId, authorId, status: 'visible' }, data });
        if (!again.count) throw new ForbiddenException('Cet avis a été modéré et ne peut plus être modifié.');
      }
    }
    const row = (await this.prisma.review.findFirstOrThrow({ where: { workId, authorId }, include: { author: AUTHOR } })) as ReviewRow;

    if (created) await this.notify(authorId, row.authorName, target, row.id);
    return { ...(await this.aggregates(workId)), review: toDto(row) };
  }

  /** AD-5: hide, delete or restore. Staff, or a creator of the work the review is about. */
  async moderate(actorId: string, id: string, action: ModerationAction): Promise<ModerationResponse> {
    const r = await this.prisma.review.findUnique({ where: { id }, select: { workId: true, work: { select: { slug: true } } } });
    if (!r) throw new NotFoundException('Avis introuvable.');
    const target = await findCommentTarget(this.prisma, 'work', r.workId);
    const res = await moderate(this.prisma, 'review', id, target?.ownerIds ?? [], actorId, action);
    await this.redis.del(`work:${r.work.slug}`); // the work page caches the count and the average for 60 s (fail-open in del)
    return res;
  }

  private async aggregates(workId: string): Promise<ReviewAggregates> {
    const a = await this.prisma.review.aggregate({
      where: { workId, status: 'visible', OR: shown() },
      _avg: { storyRating: true, artRating: true },
      _count: { _all: true },
    });
    const story = a._avg.storyRating ?? 0;
    const art = a._avg.artRating ?? 0;
    return { global: (story + art) / 2, story, art, count: a._count._all };
  }

  /** The creators hear about a new review (not an edit). Best-effort, never blocks the post. */
  private async notify(authorId: string, authorName: string, target: CommentTarget, reviewId: string): Promise<void> {
    for (const recipientId of target.ownerIds.filter((id) => id !== authorId)) {
      try {
        await this.notifications.create({ recipientId, type: 'review', refId: reviewId, sourceUserId: authorId, message: `${authorName} a laissé un avis sur ${target.title}.` });
      } catch {
        /* best-effort */
      }
    }
  }
}

function toDto(r: ReviewRow): ReviewDto {
  const hidden = r.status === 'hidden';
  return {
    id: r.id,
    authorId: r.authorId,
    authorName: r.author?.displayName ?? r.authorName,
    authorSlug: r.author?.profileSlug ?? null,
    storyRating: r.storyRating,
    artRating: r.artRating,
    text: hidden ? '' : r.text,
    hidden,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}
