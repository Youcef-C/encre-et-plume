import type { MyProjectItem } from '@encre-et-plume/shared';
import type { PrismaService } from '../prisma/prisma.service';

/** The reviews the public work page counts (works.service.getBySlug): visible, from a live author or a seed fixture. */
export const COUNTED_REVIEWS = { status: 'visible' as const, OR: [{ authorId: null }, { author: { deletedAt: null } }] };

/** The public page's average: (story + art) / 2. */
export const ratingAvg = (story: number, art: number): number => (story + art) / 2;

/** A Work's counters for a Studio row; the review figures are filled by `attachReviewStats`. */
export function workStats(w: { readCount: number; likeCount: number; favoriteCount: number }): NonNullable<MyProjectItem['stats']> {
  return { views: w.readCount, likes: w.likeCount, favorites: w.favoriteCount, rating: null, reviews: 0 };
}

/** Rating + review count for a page of rows, from the Review rows themselves (one groupBy, same filter as the work page). */
export async function attachReviewStats(prisma: PrismaService, rows: Array<MyProjectItem & { _workId?: string }>): Promise<void> {
  const workIdOf = (r: MyProjectItem & { _workId?: string }) => r._workId ?? (r.kind === 'collection' ? r.id : undefined); // a collection IS its Work
  const ids = rows.filter((r) => r.stats).map(workIdOf).filter((x): x is string => !!x);
  if (ids.length === 0) return;
  const groups = await prisma.review.groupBy({
    by: ['workId'],
    where: { workId: { in: ids }, ...COUNTED_REVIEWS },
    _avg: { storyRating: true, artRating: true },
    _count: { _all: true },
  });
  const byWork = new Map(groups.map((g) => [g.workId, g]));
  for (const r of rows) {
    const g = r.stats && byWork.get(workIdOf(r) ?? '');
    if (r.stats && g) r.stats = { ...r.stats, rating: ratingAvg(g._avg.storyRating ?? 0, g._avg.artRating ?? 0), reviews: g._count._all };
  }
}
