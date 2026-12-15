// MR-7 « Mes paiements »: the payer's side of every charge (a subscription's invoice, a donation), its receipt and the
// refund requests on it. The decision on a request is the staff's (AD-12), which shares the refund machinery.

export type PaymentKind = 'subscription' | 'donation';

/**
 * `paid` | `failed` | `partially_refunded` | `refunded` are stored on the payment; `refund_requested` is a paid one with a
 * request waiting for the staff's decision (read from the request, never stored twice).
 */
export type PaymentStatus = 'paid' | 'failed' | 'refund_requested' | 'refunded' | 'partially_refunded';

export const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = {
  paid: 'Payé',
  failed: 'Échoué',
  refund_requested: 'Remboursement demandé',
  refunded: 'Remboursé',
  partially_refunded: 'Remboursé en partie',
};

export const REFUND_REASONS = ['paid_by_mistake', 'wrong_amount', 'content_unavailable', 'other'] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];

export const REFUND_REASON_LABEL: Record<RefundReason, string> = {
  paid_by_mistake: 'Paiement par erreur',
  wrong_amount: 'Montant incorrect',
  content_unavailable: 'Contenu indisponible',
  other: 'Autre',
};

/** Ruling (story « finance-confirm »): a refund can be requested for 14 days after the payment (the EU withdrawal period). */
export const REFUND_WINDOW_DAYS = 14;
export const REFUND_DETAILS_MAX = 1000;

export type RefundRequestStatus = 'pending' | 'approved' | 'denied';

export interface RefundRequestDto {
  id: string;
  reason: RefundReason;
  details: string | null;
  status: RefundRequestStatus;
  /** The staff's word on a decision (always given on a refusal). */
  decisionNote: string | null;
  createdAt: string;
  decidedAt: string | null;
}

/** One row of « Mes paiements ». */
export interface PaymentDto {
  id: string;
  kind: PaymentKind;
  /** The tier a subscription charge paid for (null for a donation, or a tier gone). */
  tierName: string | null;
  /** The work's title, or the creator's name; null when it is gone. */
  recipient: string | null;
  amountCents: number;
  currency: 'eur';
  /** null: no VAT line (the receipt shows the amount TTC only). */
  vatCents: number | null;
  refundedCents: number;
  status: PaymentStatus;
  /** « EP-000123 »; null for a failed attempt (no receipt). */
  receiptNumber: string | null;
  createdAt: string;
  /** A refund can be asked for now: paid, inside the window, no request open, something left to refund. */
  refundable: boolean;
  /** The latest request on it. */
  refundRequest: RefundRequestDto | null;
}

/** GET /me/payments */
export interface PaymentsResponse {
  items: PaymentDto[];
  nextCursor: string | null;
}

/** POST /me/payments/:id/refund-request */
export interface CreateRefundRequestBody {
  reason: RefundReason;
  details?: string;
}

/** Receipt numbers are one gap-free sequence: « EP-000123 ». */
export const receiptNumberLabel = (n: number) => `EP-${String(n).padStart(6, '0')}`;

/** « Abonnement, palier Mécène » / « Don »: what a payment was for (the recipient goes beside it). */
export const paymentLabel = (p: { kind: PaymentKind; tierName: string | null }) =>
  p.kind === 'donation' ? 'Don' : p.tierName ? `Abonnement, palier ${p.tierName}` : 'Abonnement';
