import type { MyProjectItem } from '@encre-et-plume/shared';

/** The Work's counters for a Studio row; the rating is the public page's average (story + art) / 2, null before a first review. */
export function workStats(w: { readCount: number; likeCount: number; favoriteCount: number; ratingStoryAvg: number; ratingArtAvg: number; reviewCount: number }): NonNullable<MyProjectItem['stats']> {
  return {
    views: w.readCount,
    likes: w.likeCount,
    favorites: w.favoriteCount,
    rating: w.reviewCount > 0 ? (w.ratingStoryAvg + w.ratingArtAvg) / 2 : null,
    reviews: w.reviewCount,
  };
}
