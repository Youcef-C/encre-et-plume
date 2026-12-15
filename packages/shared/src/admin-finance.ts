// AD-12 « Finances »: the admin's financial administration (admin only, never the rédaction staff). Reads across
// payments (MR-7), payouts (MR-6), refunds and chargebacks; actions on them, each one money write in ONE transaction
// with the client's idempotency key, logged (AD-10) with the admin as the actor.
import type { PaymentKind, RefundReason, RefundRequestStatus } from './payments.js';
import type { PayoutBalance, PayoutRow } from './payouts.js';

export const FINANCE_TX_TYPES = ['subscription', 'donation', 'payout', 'refund'] as const;
export type FinanceTxType = (typeof FINANCE_TX_TYPES)[number];
export const FINANCE_TX_TYPE_LABEL: Record<FinanceTxType, string> = {
  subscription: 'Abonnement',
  donation: 'Don',
  payout: 'Versement',
  refund: 'Remboursement',
};

/** One status set across the three ledgers (a payout « À venir » and a refund asked of the provider are both `pending`). */
export const FINANCE_TX_STATUSES = ['pending', 'held', 'succeeded', 'failed', 'partially_refunded', 'refunded'] as const;
export type FinanceTxStatus = (typeof FINANCE_TX_STATUSES)[number];
export const FINANCE_TX_STATUS_LABEL: Record<FinanceTxStatus, string> = {
  pending: 'En cours',
  held: 'Bloqué', // a payout parked by a freeze before its transfer
  succeeded: 'Réussi',
  failed: 'Échec',
  partially_refunded: 'Remboursé en partie',
  refunded: 'Remboursé',
};

/** Who paid or received: a person, or the work a payment supported. `null` in a row is the platform itself. */
export interface FinanceParty {
  kind: 'account' | 'work';
  id: string;
  name: string;
  /** An account whose payouts are frozen (« Versements gelés »). */
  payoutsFrozen?: boolean;
  /** An erased account (F-14): shown as plain text, it has no financial summary. */
  deleted?: true;
}

/** A person named in a finance row. `deleted`: an erased account (F-14), shown as plain text (it has no financial summary). */
export interface FinancePerson {
  id: string;
  displayName: string;
  deleted?: true;
}

export interface FinanceTransaction {
  id: string;
  type: FinanceTxType;
  status: FinanceTxStatus;
  at: string;
  amountCents: number;
  currency: 'eur';
  from: FinanceParty | null;
  to: FinanceParty | null;
  /** The payment the row is about (a refund's payment); null for a payout. */
  paymentId: string | null;
}

/** Without a start date, the « Transactions » list reads the last 90 days. */
export const FINANCE_DEFAULT_WINDOW_DAYS = 90;

export interface FinanceTransactionsQuery {
  type?: FinanceTxType;
  status?: FinanceTxStatus;
  userId?: string;
  from?: string;
  to?: string;
  page?: number;
}

/** The last daily reconciliation (MR-6): what the ledger and the provider disagree on, for a human. */
export interface ReconciliationReport {
  at: string;
  drift: Record<string, number>;
  /** Up to 10 provider or ledger ids per kind (no personal data). */
  ids: Record<string, string[]>;
}

export const RECONCILIATION_DRIFT_LABEL: Record<string, string> = {
  earning_missing: 'Paiement encaissé sans revenu enregistré',
  earning_amount: 'Montant de revenu différent',
  payout_missing: 'Virement sans versement enregistré',
  payout_amount: 'Montant de versement différent',
  payout_unknown: 'Versement sans virement chez le prestataire',
  event_unapplied: 'Événements de paiement non appliqués',
  payout_unsettled: 'Versements bloqués en cours',
  tier_tag: 'Palier mal étiqueté chez le prestataire',
  refund_missing: 'Remboursement sans trace dans le registre',
  refund_amount: 'Montant de remboursement différent',
  dispute_missing: 'Litige sans retenue enregistrée',
};

export interface FinanceTransactionsResponse {
  items: FinanceTransaction[];
  page: number;
  pageSize: number;
  total: number;
  reconciliation: ReconciliationReport | null;
}

/** The admin actions, each one FinanceAudit row and one AD-10 log entry. */
export const ADMIN_FINANCE_ACTIONS = [
  'refund_issued',
  'refund_request_approved',
  'refund_request_denied',
  'payout_frozen',
  'payout_unfrozen',
  'balance_adjusted',
  'dispute_updated',
  'subscription_cancelled_by_staff',
] as const;
export type AdminFinanceAction = (typeof ADMIN_FINANCE_ACTIONS)[number];

/** A row's history: what happened (from the ledgers) and what an admin did (with the admin's name). */
export type FinanceTimelineKind =
  | AdminFinanceAction
  | 'payment_paid'
  | 'payment_failed'
  | 'refund_requested'
  | 'refund_pending'
  | 'refund_succeeded'
  | 'refund_failed'
  | 'dispute_opened'
  | 'dispute_won'
  | 'dispute_lost'
  | 'payout_requested'
  | 'payout_paid'
  | 'payout_failed'
  | 'payout_bank_failed';

export const FINANCE_TIMELINE_LABEL: Record<FinanceTimelineKind, string> = {
  refund_issued: 'Remboursement émis',
  refund_request_approved: 'Demande de remboursement approuvée',
  refund_request_denied: 'Demande de remboursement refusée',
  payout_frozen: 'Versements gelés',
  payout_unfrozen: 'Versements réactivés',
  balance_adjusted: 'Solde ajusté',
  dispute_updated: 'Litige mis à jour',
  subscription_cancelled_by_staff: "Abonnement résilié par l'équipe",
  payment_paid: 'Paiement reçu',
  payment_failed: 'Paiement échoué',
  refund_requested: 'Remboursement demandé',
  refund_pending: 'Remboursement en cours',
  refund_succeeded: 'Remboursement effectué',
  refund_failed: 'Remboursement échoué',
  dispute_opened: 'Litige ouvert',
  dispute_won: 'Litige gagné',
  dispute_lost: 'Litige perdu',
  payout_requested: 'Versement demandé',
  payout_paid: 'Versement effectué',
  payout_failed: 'Versement échoué',
  payout_bank_failed: 'Virement refusé par la banque',
};

export interface FinanceTimelineEntry {
  at: string;
  kind: FinanceTimelineKind;
  amountCents: number | null;
  note: string | null;
  /** The admin who acted (null for what the ledgers or the payer did). */
  actor: string | null;
}

export const DISPUTE_STATUSES = ['received', 'evidence_required', 'won', 'lost'] as const;
export type DisputeStatus = (typeof DISPUTE_STATUSES)[number];
export const DISPUTE_STATUS_LABEL: Record<DisputeStatus, string> = {
  received: 'Reçu',
  evidence_required: 'Preuves requises',
  won: 'Gagné',
  lost: 'Perdu',
};

export interface FinanceDispute {
  id: string;
  pspDisputeId: string;
  status: DisputeStatus;
  amountCents: number;
  /** The provider's reason code (« fraudulent »...). */
  reason: string | null;
  dueBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
  payment: { id: string; description: string; amountCents: number; payer: FinancePerson };
  /** Held from the creators while it runs; on a lost dispute, the clawback executed on their balance. */
  heldCents: number;
  /** The staff's own « Preuves envoyées » (the status stays the provider's). */
  evidenceSubmittedAt: string | null;
  timeline: FinanceTimelineEntry[];
}

export interface FinanceDisputesResponse {
  items: FinanceDispute[];
  page: number;
  pageSize: number;
  total: number;
}

export type AdminRefundStatus = 'pending' | 'succeeded' | 'failed';
/** request (an approved request) | admin (AD-12) | closed (F-14) | provider (its dashboard) | dispute_lost */
export type AdminRefundCause = 'request' | 'admin' | 'closed' | 'provider' | 'dispute_lost';

export interface FinanceRefund {
  id: string;
  amountCents: number;
  status: AdminRefundStatus;
  reason: AdminRefundCause;
  providerRef: string | null;
  creditNoteNumber: string | null;
  failureCode: string | null;
  createdAt: string;
  settledAt: string | null;
}

export interface FinancePaymentDetail {
  transaction: FinanceTransaction;
  kind: PaymentKind;
  description: string;
  refundedCents: number;
  /** Server-computed cap of a new refund: amount − refunded − refunds still pending. */
  refundableCents: number;
  receiptNumber: string | null;
  providerRef: string;
  paymentIntentRef: string | null;
  refunds: FinanceRefund[];
  disputes: FinanceDispute[];
  timeline: FinanceTimelineEntry[];
  /** The viewing admin paid it or received it (their page, a work they hold or held a credit on): no action offered. */
  ownMoney: boolean;
}

export interface FinancePayoutDetail {
  transaction: FinanceTransaction;
  payout: PayoutRow;
  providerRef: string | null;
  destinationRef: string | null;
  bankFailureCode: string | null;
  timeline: FinanceTimelineEntry[];
}

export interface AdminRefundRequest {
  id: string;
  status: RefundRequestStatus;
  reason: RefundReason;
  details: string | null;
  createdAt: string;
  decidedAt: string | null;
  decisionNote: string | null;
  decidedBy: string | null;
  requester: FinancePerson;
  payment: { id: string; kind: PaymentKind; description: string; amountCents: number; refundedCents: number; refundableCents: number; paidAt: string | null };
  /** The viewing admin is its payer or its payee: another admin decides. */
  ownMoney: boolean;
}

export interface AdminRefundRequestsResponse {
  items: AdminRefundRequest[];
  page: number;
  pageSize: number;
  total: number;
}

export interface PayoutFreezeDto {
  creator: FinancePerson;
  reason: string;
  frozenBy: string | null;
  frozenAt: string;
}

export interface PayoutFreezesResponse {
  items: PayoutFreezeDto[];
  page: number;
  pageSize: number;
  total: number;
}

export interface BalanceAdjustmentDto {
  id: string;
  creator: FinancePerson;
  amountCents: number;
  reason: string;
  admin: string | null;
  createdAt: string;
}

export interface BalanceAdjustmentsResponse {
  items: BalanceAdjustmentDto[];
  page: number;
  pageSize: number;
  total: number;
}

export interface FinanceSubscription {
  id: string;
  status: 'pending' | 'active' | 'past_due' | 'cancelled';
  tierName: string;
  priceCents: number;
  recipient: string | null;
  currentPeriodEnd: string | null;
  cancelledAt: string | null;
}

/** « Par utilisateur »: one person's money, as payer and as creator. */
export interface FinanceUserSummary {
  person: { id: string; displayName: string; email: string };
  payments: { count: number; totalCents: number; refundedCents: number };
  donations: { count: number; totalCents: number };
  subscriptions: FinanceSubscription[];
  balance: PayoutBalance;
  payouts: PayoutRow[];
  /** Read-only, masked: never more than the IBAN's last 4 digits. */
  method: { ibanMasked: string; verified: boolean } | null;
  freeze: PayoutFreezeDto | null;
  adjustments: BalanceAdjustmentDto[];
  /** The admin actions on this person's money, newest first. */
  timeline: FinanceTimelineEntry[];
}

/** The sub-view badges (« Remboursements [3] »). */
export interface FinanceCounts {
  refundRequests: number;
  disputes: number;
}

/** Every action carries a fresh key per confirmation: a retried click replays the first answer, never a second write. */
export interface FinanceActionBody {
  idempotencyKey: string;
}
export interface ApproveRefundRequestBody extends FinanceActionBody {
  amountCents?: number;
  note?: string;
}
export interface DenyRefundRequestBody extends FinanceActionBody {
  note: string;
}
export interface AdminRefundBody extends FinanceActionBody {
  amountCents?: number;
  reason: string;
}
export interface UpdateDisputeBody extends FinanceActionBody {
  note: string;
  /** « Preuves envoyées »: the staff's own flag; the status is the provider's alone. */
  evidenceSubmitted?: boolean;
}
export interface FinanceReasonBody extends FinanceActionBody {
  reason: string;
}
export interface BalanceAdjustmentBody extends FinanceActionBody {
  amountCents: number;
  reason: string;
}

/** What an action answers: its audit row (a replay answers the first one). */
export interface FinanceActionResult {
  id: string;
  action: AdminFinanceAction;
  amountCents: number | null;
  reason: string;
  createdAt: string;
  replayed: boolean;
  /** A freeze: the payouts it parked before their transfer (one may already be at the provider: the reconciliation says). */
  heldPayouts?: { id: string; netCents: number }[];
}

/** « Versements »: what the next automatic run would pay, as of now. */
export interface PayoutProjection {
  runDate: string;
  /** Payouts it would make, and what they total. */
  payouts: number;
  grossCents: number;
  adjustmentCents: number;
  netCents: number;
  /** Creators it would skip: frozen, a payout already in flight, under the minimum. */
  frozen: number;
  inFlight: number;
  belowMinimum: number;
}

/** No self-service: an admin never acts on money that is their own (as payer, payee or the creator concerned). */
export const FINANCE_SELF_ACTION_MESSAGE = "Cette action concerne votre propre argent : une autre personne de l'administration doit s'en charger.";

export const FINANCE_PAGE_SIZE = 20;
export const FINANCE_REASON_MAX = 500;
/** A fat-finger guard on a manual adjustment: ±10 000 €. */
export const ADJUSTMENT_MAX_CENTS = 1_000_000;
