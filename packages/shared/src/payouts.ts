// MR-6 « Revenus » › « Versements »: a creator's share of the earnings ledger, paid out. Every share is the
// one in the split version RECORDED ON EACH EARNING (CS-10, « attributed when EARNED »), never the live split.

/** « commission 8 % + TVA »: the platform keeps 8 % of the gross, plus the VAT on that commission. */
export const PAYOUT_COMMISSION_PCT = 8;
/** French standard VAT rate, applied to the commission only. */
export const PAYOUT_VAT_PCT = 20;
/** Below this gross balance nothing is paid out (ruling, story « designer-confirm »): it carries over. */
export const PAYOUT_MIN_CENTS = 1000;
/**
 * Ruling (fix round 1): an earning is « En attente » for 7 days after it is earned (the provider's standard
 * availability delay in France) before it can be paid out.
 */
export const PAYOUT_PENDING_DAYS = 7;
/**
 * MR-6 × F-14 (owner, 2026-12-15): money owed to an erased account that cannot be paid out (under the minimum, no payout
 * account left) stays owed this many months after the erasure, then goes to the platform's own account. Six months:
 * the owner's choice (2026-12-15). The CGU article 12 states it in words: change both together.
 */
export const ERASED_BALANCE_HOLD_MONTHS = 6;
/** That move's reason: the adjustment's stored motif key, the action log's reason. */
export const ERASED_BALANCE_FORFEIT = 'erased_balance_forfeit';
/** How the AD-12 « Ajustements » view shows that motif. */
export const ERASED_BALANCE_FORFEIT_LABEL = `Solde d'un compte supprimé, non versé ${ERASED_BALANCE_HOLD_MONTHS} mois après la suppression : revenu à la plateforme`;

/** The instant before which an earning is available to pay out. */
export const payoutAvailableBefore = (now = new Date()) => new Date(now.getTime() - PAYOUT_PENDING_DAYS * 24 * 3600 * 1000);

/**
 * `upcoming` (« À venir »: requested, the transfer not done yet), `paid` (« Versé »), `failed` (the money went back to
 * the balance), `bank_failed` (transferred, but the bank refused the provider's payout: it waits on the payout account).
 */
export type PayoutStatus = 'upcoming' | 'held' | 'paid' | 'failed' | 'bank_failed';

export interface PayoutBreakdown {
  /** The revenue shares (the commission's base). */
  grossCents: number;
  commissionCents: number;
  vatCents: number;
  /** AD-12: Σ balance adjustments, paid as they are (a correction is not revenue: no commission nor VAT). */
  adjustmentCents: number;
  netCents: number;
}

/**
 * net = gross − commission − VAT on the commission + adjustments, in cents (each part rounded once; gross, fees and net add
 * back up). AD-12 ruling: an adjustment is a correction, not revenue, so it is outside the commission's base.
 */
export function payoutBreakdown(grossCents: number, adjustmentCents = 0): PayoutBreakdown {
  const commissionCents = Math.round((grossCents * PAYOUT_COMMISSION_PCT) / 100);
  const vatCents = Math.round((commissionCents * PAYOUT_VAT_PCT) / 100);
  return { grossCents, commissionCents, vatCents, adjustmentCents, netCents: grossCents - commissionCents - vatCents + adjustmentCents };
}

/**
 * Why « Retirer maintenant » is disabled: the payouts are frozen by an admin (AD-12), no IBAN, not verified yet, a payout
 * already in flight, under the minimum until money « en attente » becomes available (it will reach the minimum), under
 * the minimum (even with it), or (AD-12) over it but a negative adjustment leaves nothing to pay after the fees.
 */
export type PayoutBlock = 'frozen' | 'no_method' | 'unverified' | 'in_flight' | 'pending' | 'below_minimum' | 'no_net';

/** AD-12: what a creator whose payouts are frozen reads (the motif stays the staff's). */
export const PAYOUTS_FROZEN_MESSAGE = "Vos versements sont suspendus par l'équipe Encre & Plume : écrivez à l'assistance pour en savoir plus.";

/** GET /payouts/balance */
export interface PayoutBalance {
  /** « Solde disponible »: my unpaid share earned at least 7 days ago, gross (cents): what can be paid out now. */
  availableCents: number;
  /** « En attente »: my unpaid share of the last 7 days (available once each payment is 7 days old). */
  pendingCents: number;
  currency: 'eur';
  /** The next automatic payout (ISO): the 1st of next month. */
  nextScheduledDate: string;
  /** The earliest unpaid earning (ISO), the « À venir » row's period start; null with nothing unpaid. */
  since: string | null;
  /** What « Retirer maintenant » pays now. */
  breakdown: PayoutBreakdown;
  minimumCents: number;
  blocked: PayoutBlock | null;
}

/** One row of the history (Période / Brut / Net versé / Statut). */
export interface PayoutRow extends PayoutBreakdown {
  id: string;
  periodLabel: string;
  periodStart: string;
  periodEnd: string;
  status: PayoutStatus;
  requestedAt: string;
  paidAt: string | null;
}

/** GET /payouts */
export interface PayoutsResponse {
  items: PayoutRow[];
  nextCursor: string | null;
}

export interface PayoutMethodView {
  /** « ····4471 »: never more than the last 4 digits. */
  ibanMasked: string;
  verified: boolean;
}

/** POST /payouts/method/verification: the provider's identity check page, made on the creator's request. */
export interface PayoutVerificationResponse {
  url: string;
}

/** GET / PATCH /payouts/method */
export interface PayoutMethodResponse {
  method: PayoutMethodView | null;
}

export interface UpdatePayoutMethodRequest {
  iban: string;
}

/** POST /payouts/withdraw: the gross the person confirmed (the whole available balance). */
export interface WithdrawRequest {
  amountCents: number;
}

/** Spaces out, upper case: the form the provider receives. */
export const normalizeIban = (iban: string) => iban.replace(/\s+/g, '').toUpperCase();

/** ISO 13616: country, check digits, 11 to 30 alphanumerics, and the mod-97 checksum equal to 1. */
export function isValidIban(iban: string): boolean {
  const s = normalizeIban(iban);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const digits = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let rest = 0;
  for (const d of digits) rest = (rest * 10 + Number(d)) % 97;
  return rest === 1;
}

export const maskIban = (last4: string) => `····${last4}`;

const monthName = (d: Date) => d.toLocaleDateString('fr-FR', { month: 'long', timeZone: 'UTC' });
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** « Juin 2026 », « Mai à juin 2026 », « Décembre 2025 à janvier 2026 » (UTC months). */
export function payoutPeriodLabel(start: Date | string, end: Date | string): string {
  const [a, b] = [new Date(start), new Date(end)];
  const [ya, yb] = [a.getUTCFullYear(), b.getUTCFullYear()];
  if (ya === yb && a.getUTCMonth() === b.getUTCMonth()) return `${cap(monthName(a))} ${ya}`;
  return ya === yb ? `${cap(monthName(a))} à ${monthName(b)} ${yb}` : `${cap(monthName(a))} ${ya} à ${monthName(b)} ${yb}`;
}

/** The automatic payout: the 1st of the next month, UTC (ISO). */
export const nextPayoutDate = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
