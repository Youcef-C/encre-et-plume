import type { CatalogFormat } from './catalog.js';

/** DR-15: the widest window `GET /releases` answers (6 weeks), validated server-side. */
export const RELEASES_MAX_RANGE_DAYS = 42;

/** DR-15 `GET /releases` item: one chapter release of a public work. A premium chapter is only flagged, never its content. */
export interface ReleaseItem {
  chapterId: string;
  chapterNumber: number;
  chapterTitle: string;
  workId: string;
  workSlug: string;
  workTitle: string;
  cover: string | null;
  genre: string;
  format: CatalogFormat;
  is18plus: boolean;
  premium: boolean;
  releaseAt: string;
  status: 'scheduled' | 'published';
  /** Signed-in viewers only: do they follow this work's releases. */
  isFollowed: boolean;
}

/** DR-15: a public contest running in the window, drawn as a band from `startAt` to `endsAt` (ISO). */
export interface ReleaseContest {
  id: string;
  title: string;
  startAt: string;
  endsAt: string;
}

export interface ReleasesResponse {
  items: ReleaseItem[];
  /** Published (approved) contests overlapping the window, whatever the genre/format filters or scope. */
  contests: ReleaseContest[];
  /** The window held more than the cap: the list is cut, narrow the period or the filters. */
  truncated: boolean;
}

export interface ReleaseFollowState {
  following: boolean;
}
