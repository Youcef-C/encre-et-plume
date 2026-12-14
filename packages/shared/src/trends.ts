// PE-5: GET /editeur/trends, rising genres and accelerating titles from the F-23 DailyStat read series.
export const TREND_WINDOWS = [7, 30] as const;
export type TrendWindow = (typeof TREND_WINDOWS)[number];
export const TREND_DEFAULT_WINDOW: TrendWindow = 30;
/** Fewer reads than this in the window is noise, not momentum (3 reads against 1 is not +200 %). */
export const TREND_MIN_READS = 10;
export const TRENDS_LIMIT = 10;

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

export interface TrendsResponse {
  window: TrendWindow;
  risingGenres: RisingGenreDto[];
  acceleratingTitles: AcceleratingTitleDto[];
}
