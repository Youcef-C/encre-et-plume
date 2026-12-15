// PUB-3 « Avis ». One review per person per work; the aggregates cover the visible reviews only.
export const REVIEW_TEXT_MAX = 2000;
export const REVIEWS_PAGE_SIZE = 10;

export interface ReviewDto {
  id: string;
  authorId: string | null;
  authorName: string;
  authorSlug: string | null;
  storyRating: number; // 1..5
  artRating: number; // 1..5
  text: string; // '' when hidden by moderation
  hidden: boolean;
  /** AD-5: the viewer may restore this hidden review (server-computed: staff always, an owner unless staff moderated it). */
  canRestore?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Aggregates over the visible reviews: global = mean of the two dimensions. */
export interface ReviewAggregates {
  global: number;
  story: number;
  art: number;
  count: number;
}

/** GET /works/:workId/reviews */
export interface ReviewsResponse extends ReviewAggregates {
  reviews: ReviewDto[];
  nextCursor: string | null;
  /** The viewer's own review (always present when they wrote one, even outside the page). */
  mine: ReviewDto | null;
  /** AD-5: the viewer is staff or a creator of the work, so per-item moderation controls show. */
  canModerate: boolean;
}

/** POST /works/:workId/reviews (create or update the viewer's review). */
export interface CreateReviewRequest {
  storyRating: number;
  artRating: number;
  text: string;
}

export interface CreateReviewResponse extends ReviewAggregates {
  review: ReviewDto;
}

/** F-3 / PUB-3: one of a person's published reviews, on their profile « Avis » tab. */
export interface ProfileReviewItem {
  id: string;
  work: { slug: string; title: string };
  storyRating: number;
  artRating: number;
  text: string;
  createdAt: string;
}

/** GET /profiles/:slug/reviews?cursor= (newest first, REVIEWS_PAGE_SIZE per page). */
export interface ProfileReviewsResponse {
  items: ProfileReviewItem[];
  nextCursor: string | null;
}
