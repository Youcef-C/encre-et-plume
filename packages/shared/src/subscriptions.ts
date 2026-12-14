// MR-1: support tiers « Paliers & récompenses » + monthly subscriptions — shared contracts.

/** `project` = a work's group (scopeId = Work.id); `profile` = one creator (scopeId = Account.id). */
export const SUPPORT_SCOPES = ['project', 'profile'] as const;
export type SupportScope = (typeof SUPPORT_SCOPES)[number];

/** MR-1 owns pending → active; MR-4 adds the cancel / payment-failure states. */
export type SubscriptionStatus = 'pending' | 'active';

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
}

/** GET /support/tiers?scope=&id= */
export interface SupportTiersResponse {
  scope: SupportScope;
  scopeId: string;
  canEdit: boolean; // the viewer owns the scope (tier editor)
  mySubscription: MySubscriptionDto | null; // the viewer's pending/active subscription on this scope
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
