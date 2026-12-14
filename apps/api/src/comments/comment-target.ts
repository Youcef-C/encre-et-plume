import { hasPlus18Genre, isWork18Plus, type CommentTargetType } from '@encre-et-plume/shared';
import type { PrismaService } from '../prisma/prisma.service';
import type { AgeGateService } from '../age-gate/age-gate.service';
import type { EntitlementDb } from '../payments/entitlement';
import { assertChapterUnlocked } from '../reader/chapter-access';
import { PUBLIC_CONTENT } from '../moderation/visibility';

/** What PUB-2 and PUB-6 need to know about the thing a comment hangs on. */
export interface CommentTarget {
  title: string;
  /** Web path of the target. */
  path: string;
  /** Accounts to tell about a new top-level comment (current creators, or the illustration's artist). */
  ownerIds: string[];
  /** Chapter option « Autoriser les commentaires »; always true for works and illustrations. */
  allowComments: boolean;
  /** 18+ work or illustration: the age gate applies. */
  is18plus: boolean;
  /** Premium chapter: only viewers who may read it may see its comments. */
  premium: boolean;
  /** The work a chapter belongs to (premium access is decided per work); null for works/illustrations. */
  workId: string | null;
}

/**
 * The one access gate for a comment target (list, post, heart, report): age gate first, then the reader's
 * chapter access. `identityDegraded` (B-5) gives a 503 on 18+ content rather than a leak.
 */
export async function assertMayAccessTarget(
  db: EntitlementDb,
  target: CommentTarget,
  ageGate: AgeGateService,
  viewerId: string | undefined,
  identityDegraded = false,
): Promise<void> {
  if (target.is18plus) await ageGate.assertMayView18Plus(viewerId, identityDegraded);
  await assertChapterUnlocked(db, target, viewerId);
}

/** The public target of a comment, or null when it is missing, unpublished or not yet released. */
export async function findCommentTarget(
  prisma: PrismaService,
  type: CommentTargetType,
  id: string,
): Promise<CommentTarget | null> {
  const creators = { where: { retiredAt: null }, select: { accountId: true } };
  if (type === 'work') {
    const w = await prisma.work.findFirst({
      where: { id, ...PUBLIC_CONTENT },
      select: { title: true, slug: true, audienceRating: true, creators },
    });
    return w && { title: w.title, path: `/oeuvre/${w.slug}`, ownerIds: w.creators.map((c) => c.accountId), allowComments: true, is18plus: isWork18Plus(w.audienceRating), premium: false, workId: null };
  }
  if (type === 'chapter') {
    const c = await prisma.chapter.findFirst({
      where: { id, status: 'published', publishAt: { lte: new Date() }, work: PUBLIC_CONTENT },
      select: { number: true, title: true, allowComments: true, premium: true, workId: true, work: { select: { title: true, slug: true, audienceRating: true, creators } } },
    });
    return (
      c && {
        title: `${c.work.title}, chapitre ${c.number}`,
        path: `/lecteur/${c.work.slug}?chapitre=${c.number}`,
        ownerIds: c.work.creators.map((x) => x.accountId),
        allowComments: c.allowComments,
        is18plus: isWork18Plus(c.work.audienceRating),
        premium: c.premium,
        workId: c.workId,
      }
    );
  }
  const i = await prisma.illustration.findFirst({
    where: { id, ...PUBLIC_CONTENT },
    select: { title: true, artistId: true, genres: true },
  });
  return i && { title: i.title, path: `/illustration/${id}`, ownerIds: i.artistId ? [i.artistId] : [], allowComments: true, is18plus: hasPlus18Genre(i.genres), premium: false, workId: null };
}

/** Replies under a deleted (AD-5) parent are unreachable: they are not counted, hearted, reported or replied to. */
export const parentNotDeleted = { OR: [{ parentId: null }, { parent: { status: { not: 'deleted' as const } } }] };
