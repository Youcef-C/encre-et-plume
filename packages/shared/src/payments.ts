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

/**
 * A refund ASKED for (a motif, the staff's decision: AD-12) is a goodwill refund, not the statutory right of withdrawal
 * (which the payer waives at checkout for content made available at once: C. conso L221-28 13°). Ruling (story
 * « finance-confirm »): it can be asked for 14 days after the payment.
 */
export const GOODWILL_REFUND_WINDOW_DAYS = 14;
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
  /** null: no VAT computed (the receipt shows « Montant payé », never a « TTC » claim; finance to confirm the VAT treatment). */
  vatCents: number | null;
  refundedCents: number;
  status: PaymentStatus;
  /** « EP-000123 »; null for a failed attempt (no receipt). */
  receiptNumber: string | null;
  createdAt: string;
  /** When it was paid (the receipt's date); null for a failed attempt. */
  paidAt: string | null;
  /** A refund can be asked for now: paid, inside the window, no request open, something left to refund. */
  refundable: boolean;
  /** The latest request on it. */
  refundRequest: RefundRequestDto | null;
  /** One credit note (« avoir ») per refund settled on it, oldest first, an undone refund's included (with its status). */
  creditNotes: CreditNoteDto[];
}

/** A refund's own document: its number on the credit-note sequence, its date, the amount given back. */
export interface CreditNoteDto {
  refundId: string;
  /** « AV-000012 » */
  number: string;
  amountCents: number;
  issuedAt: string;
  /** `cancelled`: its refund did not go through after all (the bank sent it back); the document stays as issued. */
  status: 'issued' | 'cancelled';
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
/** Credit notes (« avoirs », one per refund) are a gap-free sequence of their own: « AV-000012 ». */
export const creditNoteNumberLabel = (n: number) => `AV-${String(n).padStart(6, '0')}`;

/**
 * The platform as its receipts name it (F-13 « Mentions légales », legal/mentions-legales.md, article 1: keep in step).
 * Copied onto each Payment when it is issued: a receipt never changes after.
 */
export const RECEIPT_ISSUER = 'Encre & Plume, service édité par CAPELLA SE - FZCO\nIFZA Business Park, DDP, PO Box 342001, Dubaï, Émirats arabes unis';

/** « Abonnement, palier Mécène » / « Don »: what a payment was for (the recipient goes beside it). */
export const paymentLabel = (p: { kind: PaymentKind; tierName: string | null }) =>
  p.kind === 'donation' ? 'Don' : p.tierName ? `Abonnement, palier ${p.tierName}` : 'Abonnement';
