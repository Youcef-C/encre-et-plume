import type { CreatorRole } from './onboarding.js';

// PE-5: GET /editeur/trends, rising genres and accelerating titles from the F-23 DailyStat read series.
export const TREND_WINDOWS = [7, 30] as const;
export type TrendWindow = (typeof TREND_WINDOWS)[number];
export const TREND_DEFAULT_WINDOW: TrendWindow = 30;
/** Fewer reads than this in the window is noise, not momentum (3 reads against 1 is not +200 %). */
export const TREND_MIN_READS = 10;
export const TRENDS_LIMIT = 10;
// Task 34: the statistics around the two lists.
/** « Part des lectures par genre »: this many genres, the rest summed as « Autres ». */
export const TREND_SHARE_GENRES = 8;
/** « Nouveaux talents » and « Les mieux notées »: rows shown. */
export const TREND_SHORT_LIMIT = 8;
/** « Les mieux notées »: counted reviews a work needs before its average means anything. */
export const TOP_RATED_MIN_REVIEWS = 3;
/** « Où sont les talents »: regions shown. */
export const TREND_REGIONS_LIMIT = 6;

export interface RisingGenreDto {
  genre: string;
  /** Growth in reads over the window against the window before it, in %, the base floored at TREND_MIN_READS. Always above 0. */
  momentum: number;
  reads: number;
  /** No reads at all before the window: shown as « Nouveau », not as a percentage. */
  isNew: boolean;
}

export interface AcceleratingTitleDto {
  workId: string;
  slug: string;
  title: string;
  genre: string;
  /** Same measure as momentum, for one work. */
  acceleration: number;
  reads: number;
  isNew: boolean;
}

/** « Chiffres clés », in display order. */
export const TREND_FIGURES = ['reads', 'works', 'chapters', 'reviews', 'creators'] as const;
export type TrendFigureKey = (typeof TREND_FIGURES)[number];

export interface TrendFigureDto {
  key: TrendFigureKey;
  /** Over the window. */
  value: number;
  /** Over the window before it. */
  previous: number;
  /** The real change in %, negative when it fell; null when `previous` is under TREND_MIN_READS (a percentage on a base
   *  that small misleads), and the tile then reads « contre <previous> sur les N jours précédents ». */
  change: number | null;
}

/** « Lectures par jour »: one finished UTC day of the window, and the same day one window earlier. */
export interface TrendDayDto {
  day: string; // yyyy-mm-dd
  reads: number;
  previous: number;
}

export interface GenreShareDto {
  /** null = « Autres » (every genre past the top TREND_SHARE_GENRES). */
  genre: string | null;
  reads: number;
  /** Whole %, the list adds up to 100 (largest remainder). */
  share: number;
}

/** Roman = histoire; Manga and One-shot = manga (an illustration collection is neither). */
export type TrendFormat = 'manga' | 'histoire';

export interface FormatShareDto {
  format: TrendFormat;
  reads: number;
  share: number;
}

/** « Nouveaux talents »: a creator whose first published work falls inside the window. */
export interface NewTalentDto {
  creatorId: string;
  slug: string;
  name: string;
  avatar: string | null;
  role: CreatorRole;
  city: string | null;
  /** Follows received inside the window. */
  followersGained: number;
}

/** « Les mieux notées »: counted and averaged like the public work page (all its reviews, not only the window's). */
export interface TopRatedWorkDto {
  workId: string;
  slug: string;
  title: string;
  genre: string;
  /** (story average + art average) / 2, out of 5. */
  average: number;
  reviews: number;
}

/** « Où sont les talents »: creators with a published work, by French region. */
export interface TalentRegionDto {
  region: string;
  creators: number;
}

export interface TrendsResponse {
  window: TrendWindow;
  risingGenres: RisingGenreDto[];
  acceleratingTitles: AcceleratingTitleDto[];
  keyFigures: TrendFigureDto[];
  dailyReads: TrendDayDto[];
  genreShares: GenreShareDto[];
  newTalents: NewTalentDto[];
  topRated: TopRatedWorkDto[];
  talentRegions: TalentRegionDto[];
  /** Both formats, manga first; empty when no read in the window. */
  formats: FormatShareDto[];
}
