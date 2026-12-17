import type { CreatorRole } from './onboarding.js';

// PE-5: GET /editeur/trends, rising genres and accelerating titles from the F-23 DailyStat read series.
/** Task 36: the period presets in days (« 7 j », « 30 j », « 90 j », « 12 mois »), sent as `window`; 7 and 30 were the
 *  only windows before, and stay valid. Any other period is `from`/`to`. */
export const TREND_WINDOWS = [7, 30, 90, 365] as const;
export type TrendWindow = (typeof TREND_WINDOWS)[number];
export const TREND_DEFAULT_WINDOW: TrendWindow = 30;
/** A custom period spans at most this many days. */
export const TREND_MAX_DAYS = 366;
/** Fewer reads than this in the window is noise, not momentum (3 reads against 1 is not +200 %). */
export const TREND_MIN_READS = 10;
/** Rows of each ranked list by default, and the most « Afficher plus » reaches (the server caps `limit` there). */
export const TRENDS_LIMIT = 10;
export const TRENDS_LIMIT_MAX = 50;
// Task 34: the statistics around the two lists.
/** « Part des lectures par genre »: this many genres, the rest summed as « Autres ». */
export const TREND_SHARE_GENRES = 8;
/** « Les mieux notées »: counted reviews a work needs before its average means anything. */
export const TOP_RATED_MIN_REVIEWS = 3;

/** Task 36: a period of finished UTC days, both ends included, and the equal-length one just before it. */
export interface TrendPeriod {
  from: string; // yyyy-mm-dd
  to: string;
  days: number;
  prevFrom: string;
  prevTo: string;
}

const DAY_MS = 86_400_000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
/** `iso` (yyyy-mm-dd) moved by `n` days. */
export const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const validDay = (s: string) => ISO_DAY.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && addDays(s, 0) === s;

/**
 * The period a trends query asks for, or the French reason it is refused (the API answers 400 with it, the page shows it
 * under the date inputs). `from`/`to` win over `window`; nothing at all is the default 30 days. Only finished days count,
 * so a period ends yesterday at the latest (UTC, like the F-23 rollup).
 */
export function trendPeriod(q: { window?: string; from?: string; to?: string }, now: Date = new Date()): TrendPeriod | string {
  const yesterday = addDays(now.toISOString().slice(0, 10), -1);
  let from: string;
  let to: string;
  if (q.from || q.to) {
    if (!q.from || !q.to) return 'Indiquez le début et la fin de la période.';
    if (!validDay(q.from) || !validDay(q.to)) return 'Date invalide : utilisez le format AAAA-MM-JJ.';
    if (q.from > q.to) return 'Le début de la période doit précéder sa fin.';
    if (q.to > yesterday) return 'La période doit se terminer au plus tard hier.';
    [from, to] = [q.from, q.to];
  } else {
    const w = q.window === undefined ? TREND_DEFAULT_WINDOW : Number(q.window);
    if (!(TREND_WINDOWS as readonly number[]).includes(w) || (q.window !== undefined && String(w) !== q.window)) return 'Période inconnue.';
    [from, to] = [addDays(yesterday, 1 - w), yesterday];
  }
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
  if (days > TREND_MAX_DAYS) return `La période ne peut pas dépasser ${TREND_MAX_DAYS} jours.`;
  return { from, to, days, prevFrom: addDays(from, -days), prevTo: addDays(from, -1) };
}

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

/** Roman = histoire; Manga and One-shot = manga (an illustration collection is neither). Also the « Format » filter. */
export const TREND_FORMATS = ['manga', 'histoire'] as const;
export type TrendFormat = (typeof TREND_FORMATS)[number];

/** Task 36: the CSV exports of the admin « Statistiques » page (GET /admin/stats/trends/export?list=…). */
export const TREND_EXPORT_LISTS = ['daily', 'genres', 'titles', 'talents', 'rated', 'regions'] as const;
export type TrendExportList = (typeof TREND_EXPORT_LISTS)[number];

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

/** « Les mieux notées »: counted and averaged like the public work page, over the reviews posted in the period (Task 36:
 *  every section follows the period; it used to be every review ever). */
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
  /** Task 36: the period every section covers (the comparisons use the one just before it). */
  period: TrendPeriod;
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
