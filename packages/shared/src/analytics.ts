import type { TrendPeriod } from './trends.js';

// F-23 — cookieless audience measurement. No cookie, no storage, no third-party SDK.

/** What an `Event` row records. The browser may only ever emit `visit` (see TrackEventRequest). */
export const EVENT_KINDS = ['visit', 'read', 'signup', 'publish'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/**
 * `POST /events` request body — the ONLY thing the browser sends, and only for `visit`.
 * The server stamps `at`, `visitorId` and `accountId`; a client may never supply them (D-5).
 * `read` / `signup` / `publish` are emitted server-side where the write already happens, so they
 * are deliberately not reachable from this endpoint.
 */
export interface TrackEventRequest {
  kind: 'visit';
  /** Pathname only. The server strips any query string defensively. */
  path?: string;
  /** Full referrer; the server reduces it to its host and never stores more. */
  ref?: string;
}

/**
 * `DailyStat.metric` values written by the nightly rollup. Rates (conversion, interaction,
 * share-who-post) are NEVER stored — AD-7 / PE-5 compute them at read time from two series.
 */
export const DAILY_METRICS = [
  'visits',
  'uniques',
  'reads',
  'signups',
  'works',
  'chapters',
  'illustrations',
  'reviews',
  'accounts',
] as const;
export type DailyMetric = (typeof DAILY_METRICS)[number];

/** `Event` rows are pruned past this age (rolling window). */
export const EVENT_RETENTION_DAYS = 90;
/** `DailyStat` rows are kept this long — the privacy policy's 25-month cap. */
export const DAILY_STAT_RETENTION_MONTHS = 25;

/** AD-7: GET /admin/stats. Counts are current totals, public ones follow the moderation visibility rule. Task 36: the query
 *  takes the Tendances period (`window` preset or `from`/`to`); the dated parts below follow it. */
export interface AdminStatsDay {
  day: string; // yyyy-mm-dd (UTC)
  visits: number;
  uniques: number;
  reads: number;
  signups: number;
}
export interface AdminStatsPublications {
  day: string; // yyyy-mm-dd (UTC)
  works: number;
  chapters: number;
  illustrations: number;
}
export interface AdminStats {
  /** Task 36: the period the series, publications, genres, works and funnel cover. */
  period: TrendPeriod;
  users: number;
  works: number;
  /** Lifetime `Work.readCount` of public works (« Lectures depuis le lancement »), not a period figure. */
  reads: number;
  contestsActive: number;
  reports: { open: number; resolved: number };
  /**
   * « Quelle part des comptes publie »: three figures, never one percentage (the funnel). `creators` counts
   * credits on a public work (chapters sit under works) or a public illustration; `publishedAuthors` only the former.
   * Task 36: over the cohort of accounts opened in the period (`registered`), whatever they did since.
   */
  funnel: { registered: number; contributors: number; creators: number; publishedAuthors: number };
  /**
   * AD-7 addendum (2026-08-05): `comments` = visible comments on the work and its chapters; `interactionRate` =
   * (likes + favoris + avis + commentaires) ÷ lectures, in percent with one decimal, null without a read.
   * Task 36 fix: over the period and the filters: ranked by the period's reads (the trends series), and every count is
   * what was made inside the period (likes = Favorite, favoris = WatchlistItem, counted reviews, visible comments).
   */
  topWorks: { id: string; slug: string; title: string; readCount: number; likeCount: number; favoriteCount: number; reviewCount: number; comments: number; interactionRate: number | null }[];
  /** Reads of the period by genre, most read first (8 at most), from the trends series (its gates and filters); `works` =
   *  works read. */
  topGenres: { genre: string; works: number; reads: number }[];
  /** The period, one entry per day: new public works, chapters put online, public illustrations. */
  publications: AdminStatsPublications[];
  /** The period from the nightly DailyStat rollup, one entry per day (zeros where nothing was rolled up). `reads` is the
   *  trends series (per-work rows, its gates and filters), so it matches every other « lectures » figure on the page. */
  series: AdminStatsDay[];
  /** Σ signups ÷ Σ uniques over the series, in percent with one decimal; null without any visitor. */
  signupConversion: number | null;
  generatedAt: string;
}
