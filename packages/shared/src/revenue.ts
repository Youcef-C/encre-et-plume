// MR-5 « Revenus » › « Aperçu »: a read-side over the earnings ledger. Every « ma part » figure applies the
// split version RECORDED ON EACH EARNING (CS-10, « attributed when EARNED »), never the live split: a member
// who left keeps seeing what was earned while a member, and a split change never restates the past.
import type { SupportScope } from './subscriptions.js';

/** « par mois » figures cover the trailing 30 days (a month of renewals, whatever the day of the month). */
export const REVENUE_WINDOW_DAYS = 30;
export const REVENUE_TREND_MONTHS = 8;

/** GET /revenue/overview — the header line and the four stat cards. */
export interface RevenueOverview {
  /** « Ma part mensuelle »: my share of what my projects and page earned over the window (subscriptions + donations). */
  myMonthlyCents: number;
  /** « Ce mois-ci »: my share of what was earned since the 1st (UTC), by kind. */
  thisMonth: { totalCents: number; subscriptionsCents: number; donationsCents: number };
  /** « Abonnements »: renewing subscriptions on my current projects and page; `delta` = started minus cancelled over the window. */
  subscribers: { count: number; delta: number };
  /** « Brut des projets »: what my current projects and page earned over the window, before the split. */
  grossCents: number;
  /** My current projects (the ones I have not left). */
  projectCount: number;
  /** « Prochain versement »: ISO date (MR-6 owns the payout schedule; the 1st of next month until then). */
  nextPayoutDate: string;
}

export type RevenueProjectState = 'current' | 'left' | 'deleted';

/** One row of « Mes projets : revenus & parts ». */
export interface RevenueProjectRow {
  scope: SupportScope;
  scopeId: string;
  /** The work's title; null for my own support page. */
  title: string | null;
  /** The work's slug; null for my own support page. */
  slug: string | null;
  /** My credit on the work (WorkCreator.role); null for my own support page. */
  role: string | null;
  /**
   * `current`: a project I am a member of. `left`: I left it (CS-10 retired credit); `deleted`: its project
   * was deleted or purged (CS-16). Either way only my share of what was earned shows, not its figures.
   */
  state: RevenueProjectState;
  subscriberCount: number | null;
  grossMonthlyCents: number | null;
  /**
   * « Ma part », in % with one decimal: my share of the window's gross under the versions recorded on its
   * earnings; with nothing earned in the window, my share in the latest recorded version. null: none yet.
   */
  mySharePct: number | null;
  /** « = /mois »: my share of the window's earnings, each under its own recorded version. */
  myMonthlyCents: number;
}

/** GET /revenue/projects — paginated rows; the totals cover every row, not the page. */
export interface RevenueProjectsResponse {
  items: RevenueProjectRow[];
  totals: { subscriberCount: number; grossMonthlyCents: number; myMonthlyCents: number };
  nextCursor: string | null;
}

/** GET /revenue/trend?months=8 — « Ma part mensuelle » per calendar month (UTC), oldest first. */
export interface RevenueTrend {
  /** `month` is « YYYY-MM »; the last one is the current (running) month. */
  months: { month: string; myCents: number }[];
  /** The last complete month against the same month a year earlier, in % with one decimal; null without a base. */
  yearOverYearPct: number | null;
}

/**
 * GET /revenue/by-tier — « Par palier » for the one of my current projects (or my page) that earned the
 * most over the window (a project first on a tie; nothing earned: my first project, else my page).
 */
export interface RevenueByTier {
  scope: SupportScope;
  scopeId: string;
  /** The work's title; null for my own support page. */
  title: string | null;
  /** Subscriptions counted (the MR-4 roster population). */
  total: number;
  /** `revenueCents`: what the tier's charges earned over the window (the tier recorded on each charge). */
  tiers: { id: string; name: string; priceCents: number; subscriberCount: number; revenueCents: number }[];
  retentionRate: number | null;
  churnRate: number | null;
}

/** MR-7 `refund`: money given back to a supporter (its amount, positive), netted from every figure. */
export const REVENUE_ACTIVITY_TYPES = ['new_sub', 'donation', 'tier_upgrade', 'cancellation', 'refund'] as const;
export type RevenueActivityType = (typeof REVENUE_ACTIVITY_TYPES)[number];

/** One entry of « Activité récente ». */
export interface RevenueActivityItem {
  id: string;
  type: RevenueActivityType;
  /**
   * null: a deleted account, a person hidden from me (MC-10), or a project I do not own: the supporters'
   * identities are the owner's, like « Dons » (MR-3) and the roster (MR-4).
   */
  actor: { id: string; displayName: string; slug: string; avatar: string | null } | null;
  /** What was paid (a first month, a donation, an upgrade's proration); for a cancellation, the monthly price stopped; for a refund, what was given back. */
  amountCents: number;
  /** The tier (subscriptions); null for a donation. */
  tierName: string | null;
  scope: SupportScope;
  scopeId: string;
  /** The work's title; null for my own support page. */
  scopeTitle: string | null;
  createdAt: string;
}

export interface RevenueActivityResponse {
  items: RevenueActivityItem[];
  nextCursor: string | null;
}
