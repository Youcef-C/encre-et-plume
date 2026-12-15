import type { FundingGoalDto } from './work.js';

// MR-1: support tiers « Paliers & récompenses » + monthly subscriptions — shared contracts.

/** `project` = a work's group (scopeId = Work.id); `profile` = one creator (scopeId = Account.id). */
export const SUPPORT_SCOPES = ['project', 'profile'] as const;
export type SupportScope = (typeof SUPPORT_SCOPES)[number];

/**
 * pending (checkout open) → active (paid, renews monthly) → past_due (MR-4: a renewal failed, the provider
 * retries) | cancelled (MR-4: no further renewal; access runs until `currentPeriodEnd`, then it is over).
 * Access is never the status alone: a subscription is LIVE while its paid period runs (API entitlement.ts).
 */
export type SubscriptionStatus = 'pending' | 'active' | 'past_due' | 'cancelled';

/** Bound on tiers per scope: keeps the unpaginated tier list owner-bounded. */
export const MAX_SUPPORT_TIERS = 12;

export interface SupportTierDto {
  id: string;
  name: string;
  priceCents: number; // monthly, EUR
  perks: string[]; // « récompenses », in order
  popular: boolean; // « POPULAIRE » badge (at most one per scope)
  order: number;
  subscriberCount: number; // active subscriptions on this tier
}

export interface MySubscriptionDto {
  id: string;
  tierId: string;
  status: SubscriptionStatus;
  /** MR-4: the paid period still runs (chapters and perks open); false for a failing one past its end. */
  access: boolean;
}

/** GET /support/tiers?scope=&id= */
export interface SupportTiersResponse {
  scope: SupportScope;
  scopeId: string;
  canEdit: boolean; // the viewer owns the scope (tier editor)
  mySubscription: MySubscriptionDto | null; // the viewer's subscription holding this scope (MR-4: a held one over an open checkout)
  /** MR-3: the scope has someone to receive a « Soutien libre » (a work with no project has nobody). */
  acceptsDonations: boolean;
  tiers: SupportTierDto[];
}

export interface SupportTierInput {
  name: string;
  priceCents: number;
  perks: string[];
  popular: boolean;
}

/** POST /support/tiers */
export interface CreateSupportTierRequest extends SupportTierInput {
  scope: SupportScope;
  scopeId: string;
}

/** PATCH /support/tiers/:id — `order` moves the tier to that index. */
export type UpdateSupportTierRequest = Partial<SupportTierInput> & { order?: number };

/** POST /subscriptions */
export interface CreateSubscriptionRequest {
  scope: SupportScope;
  scopeId: string;
  tierId: string;
  /** MR-7: « Je demande l'accès immédiat et je renonce à mon droit de rétractation » (L221-28 13°), ticked. */
  withdrawalWaiver: true;
}

export interface SubscriptionDto {
  id: string;
  scope: SupportScope;
  scopeId: string;
  tierId: string;
  status: SubscriptionStatus;
  startedAt: string | null;
  currentPeriodEnd: string | null;
}

export interface CreateSubscriptionResponse {
  subscription: SubscriptionDto;
  /** The provider's hosted payment page (or the local « paiement simulé » page without a key). */
  checkoutUrl: string;
}

// MR-2: funding goals « Objectifs de financement » (€ per month, in cents like the tiers).

/** Bound on goals per scope: keeps the unpaginated list owner-bounded. */
export const MAX_FUNDING_GOALS = 10;

/** GET /support/goals?scope=&id= (and every goal write, which answers the refreshed list). */
export interface FundingGoalsResponse {
  scope: SupportScope;
  scopeId: string;
  canEdit: boolean; // the viewer owns the scope
  goals: FundingGoalDto[];
}

export interface FundingGoalInput {
  title: string;
  description: string;
  targetCents: number; // monthly target, whole euros
}

/** POST /support/goals */
export interface CreateFundingGoalRequest extends FundingGoalInput {
  scope: SupportScope;
  scopeId: string;
}

/** PATCH /support/goals/:id — `order` moves the goal to that index. */
export type UpdateFundingGoalRequest = Partial<FundingGoalInput> & { order?: number };

// MR-3: one-off donations « Soutien libre » and the creator's « Dons » tab.

/** Whole euros, like the tiers: 1 € to 500 € (a typo guard on the high side). */
export const DONATION_MIN_CENTS = 100;
export const DONATION_MAX_CENTS = 50_000;
export const DONATION_MESSAGE_MAX = 500;

/** pending (checkout open) → paid (the provider confirmed) | failed (expired / payment failed). */
export type DonationStatus = 'pending' | 'paid' | 'failed';

/** POST /donations */
export interface CreateDonationRequest {
  scope: SupportScope;
  scopeId: string;
  amountCents: number;
  message?: string;
}

export interface CreateDonationResponse {
  donation: { id: string; status: DonationStatus; amountCents: number };
  /** The provider's hosted payment page (or the local « paiement simulé » page without a key). */
  checkoutUrl: string;
}

export interface DonationItem {
  id: string;
  scope: SupportScope;
  scopeId: string;
  /** The work's title for a project donation; null for a donation to the creator's profile. */
  scopeTitle: string | null;
  amountCents: number;
  message: string | null;
  paidAt: string;
  thankedAt: string | null;
  /** null: a deleted account or a blocked pair, shown as « Anonyme » with no message and no thanks. */
  donor: { id: string; displayName: string; slug: string; avatar: string | null } | null;
}

/** Aggregates over the current calendar month, paid donations only. */
export interface DonationStats {
  thisMonthTotalCents: number;
  count: number;
  averageCents: number;
  largestCents: number;
}

/** GET /donations[?scope=&id=] — the owner's paid donations, newest first, cursor-paginated. */
export interface DonationsResponse {
  stats: DonationStats;
  items: DonationItem[];
  nextCursor: string | null;
}

/** POST /donations/:id/thank — the message goes to the donor as a direct message (MC-9 limits). */
export interface ThankDonationRequest {
  message: string;
}

// MR-4: subscriptions management: the owner's roster « Abonnements du projet » and the supporter's
// « Mes abonnements ».

/** The roster's segments: « Tous », « Nouveaux », « Mécènes », « À risque ». */
export const SUBSCRIBER_FILTERS = ['all', 'new', 'patrons', 'at_risk'] as const;
export type SubscriberFilter = (typeof SUBSCRIBER_FILTERS)[number];

/** « Nouveaux »: started within this many days. Retention and churn are measured over the same window. */
export const NEW_SUBSCRIBER_DAYS = 30;

/** GET /subscribers — one row per current subscription (a failed renewal still shows, flagged). */
export interface SubscriberRow {
  id: string;
  /** null: a deleted account, or a supporter hidden from the owner (MC-10), shown as « Anonyme ». */
  supporter: { id: string; displayName: string; slug: string; avatar: string | null } | null;
  tierName: string;
  /** The « Mécène » tier and above (« Mécènes »). */
  patron: boolean;
  since: string;
  monthlyCents: number;
  /** Started within NEW_SUBSCRIBER_DAYS. */
  isNew: boolean;
  /**
   * « À risque »: the last payment failed, or the supporter cancelled (access runs to the period end). The
   * reason stays with the supporter (data minimisation): the creator sees the flag only.
   */
  atRisk: boolean;
}

export interface SubscribersResponse {
  /** Every segment's size, for the chips. */
  counts: Record<SubscriberFilter, number>;
  /** The headline: subscriptions that renew (« personnes abonnées ») and those whose access still runs. */
  totals: { recurring: number; withAccess: number };
  /** Sorted by contribution (€ / mois), highest first. */
  items: SubscriberRow[];
  nextCursor: string | null;
}

/** GET /subscribers/metrics — the per-tier distribution and retention over NEW_SUBSCRIBER_DAYS. */
export interface SubscriberMetrics {
  total: number;
  tiers: { id: string; name: string; priceCents: number; count: number }[];
  /** Percentages with one decimal; null while nobody was subscribed at the start of the window. */
  retentionRate: number | null;
  churnRate: number | null;
  periodDays: number;
}

/** GET /me/subscriptions — the supporter's own subscriptions (current and past), newest first. */
export interface MySubscriptionItem {
  id: string;
  scope: SupportScope;
  scopeId: string;
  /** The work's title, or the creator's name. */
  scopeTitle: string;
  /** The scope's support page on the web; null when the work is gone (the subscription still lists, to be cancelled). */
  scopePath: string | null;
  tier: { id: string; name: string; priceCents: number };
  /** A downgrade scheduled for the next renewal (« Palier X à partir du … »). */
  nextTier: { id: string; name: string; priceCents: number } | null;
  /** The creator's avatar for a profile subscription; null for a work (its cover placeholder). */
  avatar: string | null;
  status: Exclude<SubscriptionStatus, 'pending'>;
  startedAt: string | null;
  /** Paid until: the next renewal while active, the end of access once cancelled. */
  currentPeriodEnd: string | null;
  cancelledAt: string | null;
}

export interface MySubscriptionsResponse {
  items: MySubscriptionItem[];
  nextCursor: string | null;
}

/**
 * GET /subscriptions/:id/tier-change?tierId= — what a tier change does BEFORE the supporter commits
 * (Code de la consommation L221-5 / L221-14: the price is stated before any payment obligation).
 * - `now`: an upgrade, the difference for the rest of the paid period charged at once (`amountDueCents`);
 * - `renewal`: a downgrade, nothing charged, the new tier and price from the next renewal (`effectiveAt`);
 * - `keep`: the current tier again, which cancels the downgrade already scheduled.
 */
export interface TierChangePreview {
  tier: { id: string; name: string; priceCents: number };
  when: 'now' | 'renewal' | 'keep';
  amountDueCents: number;
  effectiveAt: string | null;
  /** Sent back with the PATCH: the charge is computed at this instant, so it is the amount shown. */
  prorationDate: number;
}

/**
 * PATCH /subscriptions/:id — echoes the preview the supporter saw: its instant, the amount charged now and
 * the new monthly price. Any difference (a tier price edited, a renewal in between) is a 409: the amount
 * charged is always the amount shown.
 */
export interface ChangeSubscriptionTierRequest {
  tierId: string;
  prorationDate: number;
  expectedAmountCents: number;
  expectedPriceCents: number;
  /** MR-7: an upgrade charged at once gives immediate access: the same waiver as subscribing (L221-28 13°), ticked. */
  withdrawalWaiver?: true;
}

export interface ChangeSubscriptionTierResponse {
  subscription: MySubscriptionItem;
  /** The bank asks the supporter to confirm the upgrade's payment (DSP2 strong authentication): go there. */
  confirmUrl: string | null;
}
