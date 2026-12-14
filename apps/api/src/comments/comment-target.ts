import type { CommentTargetType } from '@encre-et-plume/shared';
import type { PrismaService } from '../prisma/prisma.service';

/** What PUB-2 and PUB-6 need to know about the thing a comment hangs on. */
export interface CommentTarget {
  title: string;
  /** Web path of the target. */
  path: string;
  /** Accounts to tell about a new top-level comment (current creators, or the illustration's artist). */
  ownerIds: string[];
  /** Chapter option « Autoriser les commentaires »; always true for works and illustrations. */
  allowComments: boolean;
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
      where: { id, publishedAt: { not: null } },
      select: { title: true, slug: true, creators },
    });
    return w && { title: w.title, path: `/oeuvre/${w.slug}`, ownerIds: w.creators.map((c) => c.accountId), allowComments: true };
  }
  if (type === 'chapter') {
    const c = await prisma.chapter.findFirst({
      where: { id, status: 'published', publishAt: { lte: new Date() }, work: { publishedAt: { not: null } } },
      select: { number: true, title: true, allowComments: true, work: { select: { title: true, slug: true, creators } } },
    });
    return (
      c && {
        title: `${c.work.title}, chapitre ${c.number}`,
        path: `/lecteur/${c.work.slug}?chapitre=${c.number}`,
        ownerIds: c.work.creators.map((x) => x.accountId),
        allowComments: c.allowComments,
      }
    );
  }
  const i = await prisma.illustration.findFirst({
    where: { id, publishedAt: { not: null } },
    select: { title: true, artistId: true },
  });
  return i && { title: i.title, path: `/illustration/${id}`, ownerIds: i.artistId ? [i.artistId] : [], allowComments: true };
}
