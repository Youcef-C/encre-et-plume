import { Logger } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { ProviderEvent } from './payment-provider';
import { openRefund, reverseEarning, settleRefund, unsettleRefund } from './refunds';
import { paymentDescription } from './receipts';
import { webOrigin } from './payment-provider';
import { RECEIPT_ISSUER, type PaymentKind } from '@encre-et-plume/shared';

type Tx = Prisma.TransactionClient;

export interface Share {
  accountId: string;
  pct: number;
}

/**
 * What the processor does after commit: tell the creator of a first activation or a paid donation; or, an
 * upgrade paid, have the provider subscription name its new tier (MR-4 × MR-6: after a bank confirmation
 * nobody else does, and its next invoices would carry the old tag).
 */
export type Notice =
  | { kind: 'subscription'; supporterId: string; supporterName: string; tierName: string; scope: string; scopeId: string }
  | { kind: 'donation'; donationId: string; donorId: string; donorName: string; amountCents: number; scope: string; scopeId: string }
  | { kind: 'retag'; subscriptionId: string }
  | { kind: 'payout_failed'; creatorId: string; payoutId: string; netCents: number }
  // F-16: a renewal the bank refused, for the supporter's e-mail (`attempt` > 1 = a relance; no next try = the last).
  | { kind: 'payment_failed'; supporterId: string; scope: string; scopeId: string; amountCents: number; attempt: number; nextAttemptAt: number | null }
  // MR-7: the payer's receipt, e-mailed; a payment to a page or work nobody is left to receive, refunded in full.
  | { kind: 'receipt'; paymentId: string }
  | { kind: 'closed_refund'; refundId: string; paymentId: string }
  // Fix round 1: a refund the payer was promised did not go through (failed at the provider, before or after it succeeded).
  | { kind: 'refund_failed'; refundId: string };

/**
 * Who shares a scope's revenue RIGHT NOW: a project's CURRENT members holding a share (a retired
 * WorkCreator keeps its credit and its past earnings, not future revenue: CS-10), a profile its owner
 * alone. `null` when a project's shares do not total 100 % (never guessed at).
 */
async function liveShares(tx: Tx, scope: string, scopeId: string): Promise<Share[] | null> {
  if (scope === 'profile') return [{ accountId: scopeId, pct: 100 }];
  const rows = await tx.workCreator.findMany({
    where: { workId: scopeId, retiredAt: null, sharePct: { gt: 0 } },
    select: { accountId: true, sharePct: true },
    orderBy: { accountId: 'asc' },
  });
  const shares = rows.map((r) => ({ accountId: r.accountId, pct: r.sharePct }));
  return shares.reduce((sum, s) => sum + s.pct, 0) === 100 ? shares : null;
}

// By value: JSONB hands the keys back in its own order.
const sameShares = (a: Share[], b: Share[]) =>
  a.length === b.length && a.every((s, i) => s.accountId === b[i].accountId && s.pct === b[i].pct);

async function appendIfMoved(tx: Tx, scope: string, scopeId: string, shares: Share[], reason?: SplitReason) {
  const latest = await tx.revenueSplit.findFirst({ where: { scope, scopeId }, orderBy: { version: 'desc' } });
  if (latest && sameShares(latest.shares as unknown as Share[], shares)) return latest;
  // A concurrent append of the same version hits @@unique([scope, scopeId, version]): the transaction
  // rolls back (a payment job retries; a CS-10 change answers an error and can be redone).
  return tx.revenueSplit.create({
    data: { scope, scopeId, version: (latest?.version ?? 0) + 1, shares: shares as unknown as Prisma.InputJsonValue, reason },
  });
}

/** Why a version was appended, when it was not a CS-10 change (RevenueSplit.reason). */
export type SplitReason = 'account_erased';

/**
 * CLAUDE.md « Revenue is attributed when EARNED »: RevenueSplit is append-only and versioned AT EVERY
 * SPLIT CHANGE. CS-10 calls this inside each of its own split-writing transactions (project create,
 * revoke, share update) BEFORE and AFTER the mutation: « before » pins the split that was in force
 * (a legacy project gets its first version here), « after » the new one, both with the change's time.
 * Lenient on purpose: a project whose shares do not total 100 % gets no version rather than a failed
 * membership change (a payment on it then fails loudly instead, see splitAt).
 */
export async function snapshotSplit(tx: Tx, scope: string, scopeId: string, reason?: SplitReason) {
  const shares = await liveShares(tx, scope, scopeId);
  return shares && appendIfMoved(tx, scope, scopeId, shares, reason);
}

/**
 * F-14 × CS-10 (ruling): an erased member's `freed` percentage goes to the remaining live members pro rata of
 * what they hold (equally when they hold nothing), in whole percentages by largest remainder, ties to the
 * first in `members` order. The total is kept (Σ before + freed).
 */
export function redistributeShare(freed: number, members: Share[]): Share[] {
  // Integers only: each member's cut of `freed` is floor(freed x weight / total) with an exact integer remainder
  // ((freed x weight) % total); the percents left go to the largest remainders, ties to the first in order.
  const held = members.reduce((sum, m) => sum + m.pct, 0);
  const weight = (m: Share) => (held > 0 ? m.pct : 1);
  const total = held > 0 ? held : members.length;
  const parts = members.map((m, i) => ({ i, add: Math.floor((freed * weight(m)) / total), rem: (freed * weight(m)) % total }));
  let left = freed - parts.reduce((sum, p) => sum + p.add, 0);
  for (const p of [...parts].sort((a, b) => b.rem - a.rem || a.i - b.i)) if (left-- > 0) p.add += 1;
  return members.map((m, i) => ({ accountId: m.accountId, pct: m.pct + parts[i].add }));
}

/** The live split, versioned; a project split that does not total 100 % fails the job (retry, then dead-letter). */
export async function splitInForce(tx: Tx, scope: string, scopeId: string) {
  const version = await snapshotSplit(tx, scope, scopeId);
  if (!version) throw new Error(`revenue split of ${scope} ${scopeId} does not total 100 %`);
  return version;
}

/**
 * The version in force WHEN the money was earned, whatever the queue lag, retries or a dead-letter
 * replay: the latest version created at or before `earnedAt`; else the earliest one (it is the
 * « before » snapshot of the first change, taken after the earning); the live split only when the scope
 * has no version at all yet.
 */
export async function splitAt(tx: Tx, scope: string, scopeId: string, earnedAt: Date) {
  return (
    (await tx.revenueSplit.findFirst({ where: { scope, scopeId, createdAt: { lte: earnedAt } }, orderBy: { version: 'desc' } })) ??
    (await tx.revenueSplit.findFirst({ where: { scope, scopeId }, orderBy: { version: 'asc' } })) ??
    (await splitInForce(tx, scope, scopeId))
  );
}

interface InvoiceObject {
  id: string;
  amount_paid: number;
  amount_due?: number;
  attempt_count?: number;
  next_payment_attempt?: number | null;
  currency: string;
  parent?: {
    subscription_details?: {
      subscription?: string | null;
      // tierId: the tier a checkout paid for (MR-1); upgradeTierId: the tier an upgrade's proration pays for (MR-4).
      metadata?: { subscriptionId?: string; tierId?: string; upgradeTierId?: string } | null;
    } | null;
  } | null;
  lines?: { data?: { period?: { end?: number } }[] };
}

const logger = new Logger('PaymentLedger');

interface SubscriptionObject {
  id: string;
  canceled_at?: number | null;
  metadata?: { subscriptionId?: string } | null;
}

/**
 * MR-7 fix round 1: what an event's money write needs from the provider, asked by the worker BEFORE its transaction (no
 * transaction spans a provider call; stripe-events.processor.ts hintsFor).
 */
export interface EventHints {
  /** invoice.paid: the provider payment behind the invoice (refunds, disputes and dashboard refunds find the charge by it). */
  paymentIntentRef?: string | null;
  /** refund.* / charge.dispute.* on a provider payment no Payment is linked to yet: the subscription invoice it paid. */
  invoiceRef?: string | null;
}

/**
 * Applies one verified provider event inside the caller's transaction. Logs carry ids only (RGPD).
 * - `invoice.paid` (MR-1: the first charge and every renewal; MR-4: an upgrade's proration): one Earning
 *   per invoice against the split in force when it was earned. The tier: a first charge takes the tier its
 *   checkout was for (metadata `tierId`); a renewal (it moves paid-through forward) lands the downgrade the
 *   row scheduled (`nextTierId`); a charge inside the paid period is an upgrade's (metadata `upgradeTierId`).
 *   MR-7: with its Payment (the payer's receipt); a charge for a page or work nobody is left to receive (an erased
 *   creator, a work with no live member) or by an erased payer is refunded in full and the subscription stops at once.
 * - `invoice.payment_failed` (MR-4): a renewal the provider could not charge → past_due (« À risque »); MR-7: the
 *   attempt is in the payer's history as failed.
 * - `customer.subscription.deleted` (MR-4): the provider ended it (a cancel's period ran out, or its
 *   retries did) → cancelled.
 * - a one-off checkout (MR-3 donation): paid → the donation, its Earning and its Payment; expired / failed → failed.
 * - `account.updated` (MR-6, a payout account): its method is verified when the provider can pay it.
 * - `refund.*` (MR-7): a refund the provider made (ours, or one from its dashboard) settles; `charge.dispute.*`: the
 *   disputed amount is held, then released (won) or kept as a refund (lost); every one of them moves its AD-12 worklist row.
 * Everything else is acknowledged and ignored. User-initiated changes (cancel, resume, tier) are written
 * by the API once the provider confirmed them, so `customer.subscription.updated` is not mirrored: no
 * other writer exists (drift is MR-6's reconciliation).
 */
export async function applyPaymentEvent(tx: Tx, event: ProviderEvent, hints: EventHints = {}): Promise<Notice[]> {
  if (event.type.startsWith('checkout.session.')) return applyDonationEvent(tx, event);
  if (event.type === 'invoice.payment_failed') return applyPaymentFailed(tx, event);
  if (event.type === 'customer.subscription.deleted') return applySubscriptionEnded(tx, event);
  if (event.type.startsWith('refund.')) return applyRefundEvent(tx, event, hints);
  if (event.type.startsWith('charge.dispute.')) return applyDisputeEvent(tx, event, hints);
  if (event.type === 'account.updated') {
    // Never older than the last applied (events arrive in any order: an older state never flips it back). The same
    // second applies: the provider's time is whole seconds, and a later change within it must not be dropped.
    const account = event.data.object as { id: string; payouts_enabled?: boolean };
    const at = new Date(event.created * 1000);
    await tx.payoutMethod.updateMany({
      where: { providerRef: account.id, OR: [{ providerEventAt: null }, { providerEventAt: { lte: at } }] },
      data: { verified: !!account.payouts_enabled, providerEventAt: at },
    });
    return [];
  }
  if (event.type === 'payout.failed' || event.type === 'payout.paid') return applyBankPayout(tx, event);
  if (event.type !== 'invoice.paid') return [];
  const invoice = event.data.object as unknown as InvoiceObject;
  const details = invoice.parent?.subscription_details;
  const subscriptionId = details?.metadata?.subscriptionId;
  if (!subscriptionId) return []; // an invoice that is not one of our support subscriptions

  await lockSubscription(tx, subscriptionId);
  const sub = await tx.subscription.findUnique({
    where: { id: subscriptionId },
    include: { supporter: { select: { displayName: true, deletedAt: true } } },
  });
  if (!sub) {
    // Money we cannot attribute: acknowledged (marked processed) but loud, for reconciliation (MR-6).
    logger.warn(`invoice.paid for unknown subscription ${subscriptionId}: event ${event.id}, invoice ${invoice.id}`);
    return [];
  }

  const earnedAt = new Date(event.created * 1000);
  const periodEnd = invoice.lines?.data?.[0]?.period?.end;
  // Paid-through only ever moves forward, whatever order the provider's events arrive in.
  const paidThrough = periodEnd !== undefined ? new Date(periodEnd * 1000) : null;
  const advances = !!paidThrough && (!sub.currentPeriodEnd || paidThrough > sub.currentPeriodEnd);
  const upgradeTierId = details?.metadata?.upgradeTierId;
  const tierId =
    sub.status === 'pending'
      ? (details?.metadata?.tierId ?? sub.tierId) // the tier THIS checkout was for (the pending row may have been re-pointed)
      : advances
        ? (sub.nextTierId ?? sub.tierId) // a renewal: the downgrade scheduled for it lands
        : await upgradeTier(tx, sub, upgradeTierId); // a charge inside the paid period: an upgrade
  // MR-5: why this charge was made, recorded with it (« Activité récente »).
  const reason = sub.status === 'pending' ? 'first' : !advances && upgradeTierId ? 'upgrade' : 'renewal';

  // Second idempotency key: the invoice id. A charge is counted once, whatever event redelivers it.
  let paymentId: string | null = null;
  if (invoice.amount_paid > 0 && !(await tx.earning.findUnique({ where: { providerRef: invoice.id }, select: { id: true } }))) {
    const split = await splitAt(tx, sub.scope, sub.scopeId, earnedAt);
    const earning = await tx.earning.create({
      data: {
        kind: 'subscription',
        scope: sub.scope,
        scopeId: sub.scopeId,
        amountCents: invoice.amount_paid,
        currency: invoice.currency,
        earnedAt,
        providerRef: invoice.id,
        subscriptionId: sub.id,
        tierId,
        reason,
        splitId: split.id,
      },
    });
    paymentId = await recordPayment(tx, {
      payerId: sub.supporterId,
      kind: 'subscription',
      refId: sub.id,
      scope: sub.scope,
      scopeId: sub.scopeId,
      tierId,
      amountCents: invoice.amount_paid,
      currency: invoice.currency,
      providerRef: invoice.id,
      paymentIntentRef: hints.paymentIntentRef ?? null, // looked up by the worker before this transaction
      withdrawalWaivedAt: sub.withdrawalWaivedAt, // its record of the supporter's waiver (MR-7 fix round 1)
      earningId: earning.id,
      at: earnedAt,
    });
  }
  const receipt: Notice[] = paymentId && !sub.supporter.deletedAt ? [{ kind: 'receipt', paymentId }] : [];

  // A second provider subscription paid on a row that is already running elsewhere (two checkouts that
  // both completed): the money is recorded above, the row is left alone, reconciliation sorts it out.
  const providerRef = details?.subscription ?? null;
  if (sub.status !== 'pending' && sub.providerRef && providerRef && sub.providerRef !== providerRef) {
    logger.warn(
      `second provider subscription ${providerRef} paid for active subscription ${sub.id} (${sub.providerRef}): event ${event.id}, invoice ${invoice.id}`,
    );
    return receipt;
  }

  // MR-7 × F-14: a charge for a page or work nobody is left to receive (the creator erased, no live member on the work,
  // a removed collection) or by an erased payer: the first one of a checkout paid in its expiry window, or a renewal
  // that a lost or racing provider cancel let through. Nobody is there to receive it, or to use it: the subscription
  // stops at once (the refunded period gives no access), the payment is refunded in full (the refund job also cancels
  // it at the provider), the payer is told. Recorded, so the receipt and the refund are in its history.
  if (paymentId && (await chargedAfterClosing(tx, sub.supporter.deletedAt, sub.scope, sub.scopeId, earnedAt))) {
    const now = new Date();
    await tx.subscription.update({
      where: { id: sub.id },
      data: {
        status: 'cancelled',
        tierId,
        providerRef: providerRef ?? sub.providerRef,
        checkoutRef: null,
        startedAt: sub.startedAt ?? earnedAt,
        currentPeriodEnd: now,
        cancelledAt: sub.cancelledAt ?? now,
      },
    });
    const refund = await openRefund(tx, paymentId, { reason: 'closed' });
    return [{ kind: 'closed_refund', refundId: refund.id, paymentId }];
  }

  await tx.subscription.update({
    where: { id: sub.id },
    data: {
      // MR-4: a charge never revives a cancelled subscription (an upgrade paid after the cancel); only a
      // retried renewal that moves paid-through forward brings a past_due one back.
      status: sub.status === 'cancelled' ? 'cancelled' : sub.status === 'past_due' && !advances ? 'past_due' : 'active',
      tierId,
      ...(advances && { nextTierId: null }),
      providerRef: providerRef ?? sub.providerRef,
      checkoutRef: null,
      startedAt: sub.startedAt ?? earnedAt,
      ...(advances && { currentPeriodEnd: paidThrough }),
    },
  });
  // AD-10: an upgrade the bank confirmed after the API answered moves the tier here: the supporter's change, logged
  // in this event's transaction. Only when this event moved it: the API logs the moves it made itself, and a
  // redelivery finds the tier already there. (A renewal landing a scheduled downgrade was logged when scheduled.)
  if (sub.status !== 'pending' && !advances && tierId !== sub.tierId) {
    await tx.userActionLog.create({
      data: { actorId: sub.supporterId, action: 'subscription_change', targetType: sub.scope === 'project' ? 'work' : 'account', targetId: sub.scopeId },
    });
  }
  if (reason === 'upgrade' && (providerRef ?? sub.providerRef)) return [...receipt, { kind: 'retag', subscriptionId: sub.id }];
  if (sub.status !== 'pending') return receipt; // the creator hears of a NEW supporter only

  const tier = await tx.supportTier.findUnique({ where: { id: tierId }, select: { name: true } });
  return [
    ...receipt,
    {
      kind: 'subscription',
      supporterId: sub.supporterId,
      supporterName: sub.supporter.displayName,
      tierName: tier?.name ?? '',
      scope: sub.scope,
      scopeId: sub.scopeId,
    },
  ];
}

/**
 * MR-7 × F-14: when the scope closed (nobody left to receive money paid to it), or null while it is open: an erased
 * creator's page (its deletion time); a work with no live member (the last credit's retirement or its account's erasure;
 * a work with no credit at all, long closed); a work whose project was deleted (CS-16, its deletion time). Fix round 1:
 * a charge is refunded only if it was MADE after that time (a
 * renewal charged before an erasure but applied later is the creator's).
 */
export async function closedAt(tx: Tx, scope: string, scopeId: string): Promise<Date | null> {
  if (scope === 'profile') {
    const owner = await tx.account.findUnique({ where: { id: scopeId }, select: { deletedAt: true } });
    return owner ? owner.deletedAt : new Date(0);
  }
  // CS-16 (owner, 2026-12-17: « Cancel and notify »): a deleted project's work closes with it, its credits kept. The
  // delete is read from its durable history row (kept by the 30-day purge, unlike Project.deletedAt), and the earlier of
  // the delete and the last member leaving wins (LEAST skips a NULL).
  const [w] = await tx.$queryRaw<{ closedAt: Date | null }[]>`
    SELECT LEAST(
      CASE WHEN bool_or(wc."retiredAt" IS NULL AND a."deletedAt" IS NULL) THEN NULL ELSE COALESCE(max(COALESCE(wc."retiredAt", a."deletedAt")), 'epoch') END,
      (SELECT max(ge."createdAt") FROM "GroupEvent" ge WHERE ge."workId" = ${scopeId}::uuid AND ge.kind = 'project_deleted')
    ) AS "closedAt"
    FROM "WorkCreator" wc JOIN "Account" a ON a.id = wc."accountId"
    WHERE wc."workId" = ${scopeId}::uuid`;
  return w?.closedAt ?? null;
}

/** The charge was made after its payer was erased, or after its page or work closed: nobody is there to receive it. */
async function chargedAfterClosing(tx: Tx, payerDeletedAt: Date | null, scope: string, scopeId: string, chargedAt: Date): Promise<boolean> {
  if (payerDeletedAt && payerDeletedAt <= chargedAt) return true;
  const closed = await closedAt(tx, scope, scopeId);
  return !!closed && closed <= chargedAt;
}

interface PaymentRecord {
  withdrawalWaivedAt?: Date | null;
  payerId: string;
  kind: 'subscription' | 'donation';
  refId: string;
  scope: string;
  scopeId: string;
  tierId: string | null;
  amountCents: number;
  currency: string;
  providerRef: string;
  paymentIntentRef: string | null;
}

/**
 * MR-7 (fix round 1): what the receipt says, FROZEN when it is issued (in the transaction that records the charge): what
 * it paid for with the names of that day, the issuer, the legal notice's URL. Never re-read from the live rows after.
 */
async function issued(tx: Tx, p: Pick<PaymentRecord, 'kind' | 'tierId' | 'scope' | 'scopeId'>) {
  const tier = p.tierId ? await tx.supportTier.findUnique({ where: { id: p.tierId }, select: { name: true } }) : null;
  const recipient =
    p.scope === 'project'
      ? ((await tx.work.findUnique({ where: { id: p.scopeId }, select: { title: true } }))?.title ?? null)
      : ((await tx.account.findUnique({ where: { id: p.scopeId }, select: { displayName: true } }))?.displayName ?? null);
  return {
    description: paymentDescription({ kind: p.kind as PaymentKind, tierName: tier?.name ?? null, recipient }),
    issuer: RECEIPT_ISSUER,
    legalUrl: `${webOrigin()}/mentions-legales`,
  };
}

/**
 * MR-7: the payer's side of a charge, in the transaction that records its Earning: one Payment per charge, numbered on
 * the gap-free receipt sequence, its receipt frozen (`issued`). The number comes from the counter row's UPDATE (a row
 * lock held to commit: a rollback gives it back, so no number is ever skipped). A failed attempt recorded first (the
 * provider retried the same invoice) becomes the paid one. ponytail: one counter row serialises the paid events'
 * commits; a counter per year if it ever becomes the bottleneck.
 */
async function recordPayment(tx: Tx, p: PaymentRecord & { earningId: string; at: Date }): Promise<string> {
  const { at, ...fields } = p;
  const existing = await tx.payment.findUnique({ where: { providerRef: p.providerRef }, select: { id: true, status: true } });
  if (existing && existing.status !== 'failed') return existing.id;
  const [{ value }] = await tx.$queryRaw<{ value: number }[]>`UPDATE "ReceiptCounter" SET value = value + 1 WHERE id = 1 RETURNING value`;
  const data = { ...fields, ...(await issued(tx, p)), status: 'paid', receiptNumber: value, paidAt: at };
  if (existing) return (await tx.payment.update({ where: { id: existing.id }, data, select: { id: true } })).id;
  return (await tx.payment.create({ data: { ...data, createdAt: at }, select: { id: true } })).id;
}

/** MR-7: a charge attempt the provider could not take, in the payer's history (no receipt); never over a paid one. */
async function recordFailedPayment(tx: Tx, p: PaymentRecord & { at: Date }): Promise<void> {
  const { at, ...fields } = p;
  await tx.payment.createMany({ data: [{ ...fields, ...(await issued(tx, p)), status: 'failed', createdAt: at }], skipDuplicates: true });
}

/**
 * MR-6 (fix round 1): a payout account's own payout to its bank (Connect, `event.account`). Ours is a transfer to that
 * account; the provider then pays the bank. Refused (`payout.failed`): the latest of our payouts paid there before it
 * is flagged and its creator told; the money waits on the payout account, paid again once the bank details are fixed.
 * Paid (`payout.paid`): the earlier flags clear.
 */
async function applyBankPayout(tx: Tx, event: ProviderEvent): Promise<Notice[]> {
  const destinationRef = (event as { account?: string }).account;
  if (!destinationRef) return [];
  const at = new Date(event.created * 1000);
  if (event.type === 'payout.paid') {
    await tx.payout.updateMany({ where: { destinationRef, bankFailedAt: { not: null, lt: at } }, data: { bankFailedAt: null, bankFailureCode: null } });
    return [];
  }
  const bank = event.data.object as { failure_code?: string | null; created?: number };
  const payout = await tx.payout.findFirst({
    where: { destinationRef, status: 'paid', bankFailedAt: null, paidAt: { lte: new Date((bank.created ?? event.created) * 1000) } },
    orderBy: { paidAt: 'desc' },
    select: { id: true, creatorId: true, netCents: true },
  });
  if (!payout) return [];
  await tx.payout.update({ where: { id: payout.id }, data: { bankFailedAt: at, bankFailureCode: bank.failure_code ?? 'unknown' } });
  return [{ kind: 'payout_failed', creatorId: payout.creatorId, payoutId: payout.id, netCents: payout.netCents }];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * MR-4: the worker reads, then writes, a subscription the API may be changing at the same instant (a
 * cancel, a resume, a tier change: each one guarded update, no transaction held across the provider call).
 * Locking the row FIRST, inside this short event transaction (no network call in it), makes the read the
 * last committed state and holds the API's guarded update until this one commits: a committed cancel is
 * never overwritten back to active by a stale read. Transaction-scoped, so PgBouncer-safe.
 */
async function lockSubscription(tx: Tx, id: string): Promise<void> {
  if (UUID.test(id)) await tx.$queryRaw`SELECT id FROM "Subscription" WHERE id = ${id}::uuid FOR UPDATE`;
}

/** The tier an upgrade's proration paid for, when it is one of the subscription's own scope; else unchanged. */
async function upgradeTier(tx: Tx, sub: { id: string; scope: string; scopeId: string; tierId: string }, upgradeTierId: string | undefined) {
  if (!upgradeTierId || upgradeTierId === sub.tierId) return sub.tierId;
  const tier = await tx.supportTier.findFirst({ where: { id: upgradeTierId, scope: sub.scope, scopeId: sub.scopeId }, select: { id: true } });
  if (!tier) logger.warn(`upgrade charge names tier ${upgradeTierId} outside subscription ${sub.id}'s scope: tier unchanged`);
  return tier?.id ?? sub.tierId;
}

/**
 * MR-4: a charge failed. Only a renewal for a period not paid yet makes a running subscription past_due;
 * a refused upgrade proration (its period is the one already paid) changes nothing, nor does a charge of
 * another provider subscription. MR-7: every refused charge of ours is in the payer's history (failed). F-16: such a
 * renewal (the first failure, or a provider retry failing again on the past_due row: the relance) is the supporter's
 * notice.
 */
async function applyPaymentFailed(tx: Tx, event: ProviderEvent): Promise<Notice[]> {
  const invoice = event.data.object as unknown as InvoiceObject;
  const details = invoice.parent?.subscription_details;
  const subscriptionId = details?.metadata?.subscriptionId;
  if (!subscriptionId) return [];
  await lockSubscription(tx, subscriptionId);
  const sub = await tx.subscription.findUnique({ where: { id: subscriptionId } });
  if (sub && (invoice.amount_due ?? 0) > 0) {
    await recordFailedPayment(tx, {
      payerId: sub.supporterId,
      kind: 'subscription',
      refId: sub.id,
      scope: sub.scope,
      scopeId: sub.scopeId,
      tierId: details?.metadata?.upgradeTierId || details?.metadata?.tierId || sub.tierId,
      amountCents: invoice.amount_due!,
      currency: invoice.currency,
      providerRef: invoice.id,
      paymentIntentRef: null,
      at: new Date(event.created * 1000),
    });
  }
  const periodEnd = invoice.lines?.data?.[0]?.period?.end;
  if (!sub || (sub.status !== 'active' && sub.status !== 'past_due') || periodEnd === undefined || (details?.subscription && sub.providerRef !== details.subscription)) return [];
  if (sub.currentPeriodEnd && new Date(periodEnd * 1000) <= sub.currentPeriodEnd) return [];
  await tx.subscription.updateMany({ where: { id: sub.id, status: 'active' }, data: { status: 'past_due' } });
  return [
    {
      kind: 'payment_failed',
      supporterId: sub.supporterId,
      scope: sub.scope,
      scopeId: sub.scopeId,
      amountCents: invoice.amount_due ?? 0,
      attempt: invoice.attempt_count ?? 1,
      nextAttemptAt: invoice.next_payment_attempt ?? null,
    },
  ];
}

/**
 * MR-4: the provider ended the subscription. A running one becomes cancelled at the provider's time; one
 * the supporter had cancelled keeps its own cancel time. Only the row's own provider subscription counts.
 */
async function applySubscriptionEnded(tx: Tx, event: ProviderEvent): Promise<Notice[]> {
  const s = event.data.object as unknown as SubscriptionObject;
  const id = s.metadata?.subscriptionId;
  if (!id) return [];
  await tx.subscription.updateMany({
    where: { id, providerRef: s.id, status: { in: ['active', 'past_due'] } },
    data: { status: 'cancelled', cancelledAt: new Date((s.canceled_at ?? event.created) * 1000) },
  });
  return [];
}

interface CheckoutSessionObject {
  id: string;
  mode?: string;
  payment_status?: string;
  amount_total?: number | null;
  currency?: string | null;
  metadata?: { donationId?: string } | null;
  payment_intent?: string | null;
}

const DONATION_PAID = ['checkout.session.completed', 'checkout.session.async_payment_succeeded'];
const DONATION_FAILED = ['checkout.session.expired', 'checkout.session.async_payment_failed'];

/**
 * MR-3: a one-off checkout of ours (payment mode, tagged with a donation id). The status claim
 * (anything but paid → paid) is the second idempotency key after the event claim: whichever of
 * `completed` / `async_payment_succeeded` / a redelivery arrives first records the money, the rest
 * match nothing. A `completed` session that is not paid yet (a delayed method) waits for the async event.
 */
async function applyDonationEvent(tx: Tx, event: ProviderEvent): Promise<Notice[]> {
  const session = event.data.object as unknown as CheckoutSessionObject;
  const donationId = session.metadata?.donationId;
  if (session.mode !== 'payment' || !donationId) return []; // MR-1 subscription checkouts complete too

  if (DONATION_FAILED.includes(event.type)) {
    await tx.donation.updateMany({ where: { id: donationId, status: 'pending' }, data: { status: 'failed', checkoutRef: null } });
    // MR-7: a refused payment (not an abandoned checkout) is in the donor's history.
    const failed = event.type === 'checkout.session.async_payment_failed' && (await tx.donation.findUnique({ where: { id: donationId } }));
    if (failed && failed.status !== 'paid') {
      await recordFailedPayment(tx, {
        payerId: failed.donorId,
        kind: 'donation',
        refId: failed.id,
        scope: failed.scope,
        scopeId: failed.scopeId,
        tierId: null,
        amountCents: failed.amountCents,
        currency: session.currency ?? 'eur',
        providerRef: session.payment_intent ?? session.id,
        paymentIntentRef: session.payment_intent ?? null,
        at: new Date(event.created * 1000),
      });
    }
    return [];
  }
  if (!DONATION_PAID.includes(event.type) || session.payment_status !== 'paid') return [];

  const providerRef = session.payment_intent ?? session.id;
  const donation = await tx.donation.findUnique({ where: { id: donationId }, include: { donor: { select: { displayName: true, deletedAt: true } } } });
  if (!donation) {
    logger.warn(`payment for unknown donation ${donationId}: event ${event.id}, payment ${providerRef}`);
    return [];
  }
  const earnedAt = new Date(event.created * 1000);
  const claimed = await tx.donation.updateMany({
    where: { id: donationId, status: { not: 'paid' } },
    data: { status: 'paid', paidAt: earnedAt, providerRef, checkoutRef: null },
  });
  if (claimed.count === 0) return []; // already paid: counted once

  const amountCents = session.amount_total ?? donation.amountCents;
  if (amountCents !== donation.amountCents) {
    logger.warn(`donation ${donationId} paid ${amountCents} for ${donation.amountCents} asked: event ${event.id}, payment ${providerRef}`);
  }
  const split = await splitAt(tx, donation.scope, donation.scopeId, earnedAt);
  const currency = session.currency ?? 'eur';
  const earning = await tx.earning.create({
    data: {
      kind: 'donation',
      scope: donation.scope,
      scopeId: donation.scopeId,
      amountCents, // what was actually received
      currency,
      earnedAt,
      providerRef,
      donationId,
      splitId: split.id,
    },
  });
  const paymentId = await recordPayment(tx, {
    payerId: donation.donorId,
    kind: 'donation',
    refId: donation.id,
    scope: donation.scope,
    scopeId: donation.scopeId,
    tierId: null,
    amountCents,
    currency,
    providerRef,
    paymentIntentRef: session.payment_intent ?? null,
    earningId: earning.id,
    at: earnedAt,
  });
  // MR-7 × F-14: a gift to a page or work nobody is left to receive (or from an erased donor): refunded in full.
  if (await chargedAfterClosing(tx, donation.donor.deletedAt, donation.scope, donation.scopeId, earnedAt)) {
    const refund = await openRefund(tx, paymentId, { reason: 'closed' });
    return [{ kind: 'closed_refund', refundId: refund.id, paymentId }];
  }
  return [
    { kind: 'receipt', paymentId },
    {
      kind: 'donation',
      donationId,
      donorId: donation.donorId,
      donorName: donation.donor.displayName,
      amountCents: donation.amountCents,
      scope: donation.scope,
      scopeId: donation.scopeId,
    },
  ];
}

interface RefundObject {
  id: string;
  amount: number;
  status?: string | null;
  payment_intent?: string | { id: string } | null;
  metadata?: { refundId?: string } | null;
}

/**
 * MR-7: a refund the provider made. Ours carries its id (metadata.refundId): it settles once (settleRefund claims it).
 * One made at the provider's dashboard is recorded against the payment it refunds (found by its provider payment) and
 * settled the same way; unknown ones are left to the reconciliation (an invoice whose provider payment we never
 * learned). A pending refund waits for its `refund.updated`; a failed or cancelled one of ours is marked failed.
 */
async function applyRefundEvent(tx: Tx, event: ProviderEvent, hints: EventHints): Promise<Notice[]> {
  const r = event.data.object as unknown as RefundObject;
  const ours = r.metadata?.refundId && UUID.test(r.metadata.refundId) ? r.metadata.refundId : null;
  const known = ours
    ? await tx.refund.findUnique({ where: { id: ours }, select: { id: true } })
    : await tx.refund.findUnique({ where: { providerRef: r.id }, select: { id: true } });
  if (r.status === 'failed' || r.status === 'canceled') {
    if (!known) return [];
    const at = new Date(event.created * 1000);
    // Pending → failed; succeeded → undone (re-credited). Either way the payer was promised this money: told.
    const { count } = await tx.refund.updateMany({ where: { id: known.id, status: 'pending' }, data: { status: 'failed', failureCode: r.status } });
    const changed = count > 0 || (await unsettleRefund(tx, known.id, r.status, at));
    return changed ? [{ kind: 'refund_failed', refundId: known.id }] : [];
  }
  if (r.status !== 'succeeded') return [];
  const at = new Date(event.created * 1000);
  if (known) {
    await settleRefund(tx, known.id, r.id, at);
    return [];
  }
  const payment = await paymentOf(tx, r.payment_intent, hints);
  if (!payment) {
    logger.warn(`refund ${r.id} matches no payment of ours: event ${event.id}`);
    return [];
  }
  const created = await tx.refund.create({ data: { paymentId: payment.id, amountCents: r.amount, reason: 'provider' }, select: { id: true } });
  await settleRefund(tx, created.id, r.id, at);
  return [];
}

interface DisputeObject {
  id: string;
  amount: number;
  status?: string;
  reason?: string | null;
  payment_intent?: string | { id: string } | null;
  evidence_details?: { due_by?: number | null } | null;
}

/** AD-12: the provider's dispute status, as the staff's worklist reads it (won and lost are final). */
const DISPUTE_STATUS: Record<string, 'received' | 'evidence_required' | 'won' | 'lost'> = {
  warning_needs_response: 'evidence_required',
  needs_response: 'evidence_required',
  warning_under_review: 'received',
  under_review: 'received',
  warning_closed: 'won',
  won: 'won',
  lost: 'lost',
};

/**
 * AD-12: the dispute's worklist row, created by its first event and moved by later ones as the provider says. Events
 * arrive in any order: a final state (won, lost) is never left, and a non-final event older than the last one applied
 * (the provider's event time; the same second applies) never moves the status back. Not money: the hold is.
 */
async function trackDispute(tx: Tx, d: DisputeObject, paymentId: string, at: Date): Promise<void> {
  const status = DISPUTE_STATUS[d.status ?? ''] ?? 'received';
  const final = status === 'won' || status === 'lost';
  const dueBy = d.evidence_details?.due_by ? new Date(d.evidence_details.due_by * 1000) : null;
  const data = { status, amountCents: d.amount, reason: d.reason ?? null, ...(dueBy && { dueBy }), resolvedAt: final ? at : null, providerEventAt: at };
  const { count } = await tx.dispute.createMany({ data: [{ paymentId, pspDisputeId: d.id, createdAt: at, ...data }], skipDuplicates: true });
  if (count) return;
  const notOlder = final ? {} : { OR: [{ providerEventAt: null }, { providerEventAt: { lte: at } }] };
  await tx.dispute.updateMany({ where: { pspDisputeId: d.id, status: { notIn: ['won', 'lost'] }, ...notOlder }, data });
}

/**
 * The Payment a provider payment paid: linked already (a donation, a subscription charge since fix round 1), else the
 * subscription invoice the worker resolved before the transaction (`hints.invoiceRef`), which links it from now on.
 */
async function paymentOf(tx: Tx, paymentIntent: string | { id: string } | null | undefined, hints: EventHints) {
  const pi = typeof paymentIntent === 'string' ? paymentIntent : (paymentIntent?.id ?? null);
  if (!pi) return null;
  const select = { id: true, earningId: true, amountCents: true, refundedCents: true };
  const linked = await tx.payment.findFirst({ where: { paymentIntentRef: pi }, select });
  if (linked || !hints.invoiceRef) return linked;
  const byInvoice = await tx.payment.findUnique({ where: { providerRef: hints.invoiceRef }, select });
  if (byInvoice) await tx.payment.update({ where: { id: byInvoice.id }, data: { paymentIntentRef: pi } });
  return byInvoice;
}

/**
 * MR-7: a chargeback. Opened: the disputed amount is HELD from the payees (an entry reversing the earning against its
 * split version, like a refund: deducted from each payee's balance, never another member's), capped at what is not
 * refunded yet (logged when it is). Closed: won (or an inquiry closed) → released (the reverse entry); lost → the money
 * went back to the payer: a settled refund on the payment for the amount held, the hold staying its reversal. Events
 * can be applied out of order (a re-drive): a « closed » applied first leaves the hold and its outcome together, so a late
 * « created » finds its hold and adds nothing.
 */
async function applyDisputeEvent(tx: Tx, event: ProviderEvent, hints: EventHints): Promise<Notice[]> {
  const d = event.data.object as unknown as DisputeObject;
  const payment = await paymentOf(tx, d.payment_intent, hints);
  if (!payment?.earningId) {
    logger.warn(`dispute ${d.id} matches no payment of ours: event ${event.id}`);
    return [];
  }
  const at = new Date(event.created * 1000);
  await trackDispute(tx, d, payment.id, at);
  if (event.type !== 'charge.dispute.created' && event.type !== 'charge.dispute.closed') return [];
  const holdOnce = async () => {
    const existing = await tx.earning.findUnique({ where: { providerRef: d.id }, select: { amountCents: true } });
    if (existing) return -existing.amountCents;
    const held = Math.max(0, Math.min(d.amount, payment.amountCents - payment.refundedCents));
    if (held < d.amount) logger.warn(`dispute ${d.id}: ${d.amount} disputed, ${held} held (the rest was refunded before): event ${event.id}`);
    if (held > 0) await reverseEarning(tx, payment.earningId!, { amountCents: -held, providerRef: d.id, reason: 'dispute', at });
    return held;
  };
  const held = await holdOnce();
  if (event.type === 'charge.dispute.created' || held === 0) return [];
  if (d.status === 'lost') {
    if (!(await tx.refund.findUnique({ where: { providerRef: d.id }, select: { id: true } }))) {
      const lost = await tx.refund.create({ data: { paymentId: payment.id, amountCents: held, reason: 'dispute_lost' }, select: { id: true } });
      await settleRefund(tx, lost.id, d.id, at);
    }
  } else {
    await reverseEarning(tx, payment.earningId, { amountCents: held, providerRef: `${d.id}_released`, reason: 'dispute_release', at });
  }
  return [];
}

const MONTH_S = 30 * 24 * 3600;

interface RenewalRow {
  id: string;
  providerRef: string | null;
  tierId: string;
  nextTierId: string | null;
  currentPeriodEnd: Date | null;
  tier: { priceCents: number };
  nextTier: { priceCents: number } | null;
}

/** The `invoice.paid` the provider sends when it renews a subscription for the month after its paid period. */
export function simulatedRenewalEvent(sub: RenewalRow, now = new Date()): ProviderEvent {
  const start = Math.floor(sub.currentPeriodEnd!.getTime() / 1000);
  const key = `${sub.id}_${start}`;
  return {
    id: `evt_sim_renew_${key}`,
    type: 'invoice.paid',
    created: Math.floor(now.getTime() / 1000),
    data: {
      object: {
        id: `in_sim_renew_${key}`,
        object: 'invoice',
        amount_paid: (sub.nextTier ?? sub.tier).priceCents,
        currency: 'eur',
        parent: {
          type: 'subscription_details',
          subscription_details: { subscription: sub.providerRef, metadata: { subscriptionId: sub.id, tierId: sub.nextTierId ?? sub.tierId } },
        },
        lines: { data: [{ period: { start, end: start + MONTH_S } }] },
      },
    },
  };
}

/**
 * MR-4, the fake provider's renewals (no card to charge, so nothing else renews): every renewing subscription
 * whose paid period is over gets the `invoice.paid` the provider would send, stored deduped on its event id
 * and applied in ONE transaction, like any provider event (the month becomes an Earning, a scheduled
 * downgrade lands). Deterministic ids: a re-run, or two workers, renew a period once. past_due and
 * cancelled subscriptions are left alone. Never runs with a real provider (its own renewals do this).
 * ponytail: one period per subscription per run; a long-dormant dev database catches up a month per run.
 */
export async function renewLapsedSimulated(
  prisma: Pick<PrismaClient, 'subscription' | '$transaction'>,
  where: Prisma.SubscriptionWhereInput = {},
  take = 200,
): Promise<number> {
  const due = (await prisma.subscription.findMany({
    where: { ...where, status: 'active', currentPeriodEnd: { lte: new Date() } },
    include: { tier: { select: { priceCents: true } }, nextTier: { select: { priceCents: true } } },
    orderBy: { id: 'asc' },
    take,
  })) as RenewalRow[];
  let renewed = 0;
  for (const sub of due) {
    const event = simulatedRenewalEvent(sub);
    const applied = await prisma.$transaction(async (tx) => {
      const { count } = await tx.paymentEvent.createMany({
        data: [{ eventId: event.id, type: event.type, payload: event as unknown as Prisma.InputJsonValue, processedAt: new Date() }],
        skipDuplicates: true,
      });
      if (count === 0) return false; // this period was already renewed
      await applyPaymentEvent(tx, event);
      return true;
    });
    if (applied) renewed++;
  }
  return renewed;
}
