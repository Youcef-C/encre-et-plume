import { Logger } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { ProviderEvent } from './payment-provider';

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
  | { kind: 'payment_failed'; supporterId: string; scope: string; scopeId: string; amountCents: number; attempt: number; nextAttemptAt: number | null };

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
 * Applies one verified provider event inside the caller's transaction. Logs carry ids only (RGPD).
 * - `invoice.paid` (MR-1: the first charge and every renewal; MR-4: an upgrade's proration): one Earning
 *   per invoice against the split in force when it was earned. The tier: a first charge takes the tier its
 *   checkout was for (metadata `tierId`); a renewal (it moves paid-through forward) lands the downgrade the
 *   row scheduled (`nextTierId`); a charge inside the paid period is an upgrade's (metadata `upgradeTierId`).
 * - `invoice.payment_failed` (MR-4): a renewal the provider could not charge → past_due (« À risque »).
 * - `customer.subscription.deleted` (MR-4): the provider ended it (a cancel's period ran out, or its
 *   retries did) → cancelled.
 * - a one-off checkout (MR-3 donation): paid → the donation and its Earning; expired / failed → failed.
 * - `account.updated` (MR-6, a payout account): its method is verified when the provider can pay it.
 * Everything else is acknowledged and ignored. User-initiated changes (cancel, resume, tier) are written
 * by the API once the provider confirmed them, so `customer.subscription.updated` is not mirrored: no
 * other writer exists (drift is MR-6's reconciliation).
 */
export async function applyPaymentEvent(tx: Tx, event: ProviderEvent): Promise<Notice | null> {
  if (event.type.startsWith('checkout.session.')) return applyDonationEvent(tx, event);
  if (event.type === 'invoice.payment_failed') return applyPaymentFailed(tx, event);
  if (event.type === 'customer.subscription.deleted') return applySubscriptionEnded(tx, event);
  if (event.type === 'account.updated') {
    // Only newer than the last applied (events arrive in any order: an older state never flips it back).
    const account = event.data.object as { id: string; payouts_enabled?: boolean };
    const at = new Date(event.created * 1000);
    await tx.payoutMethod.updateMany({
      where: { providerRef: account.id, OR: [{ providerEventAt: null }, { providerEventAt: { lt: at } }] },
      data: { verified: !!account.payouts_enabled, providerEventAt: at },
    });
    return null;
  }
  if (event.type === 'payout.failed' || event.type === 'payout.paid') return applyBankPayout(tx, event);
  if (event.type !== 'invoice.paid') return null;
  const invoice = event.data.object as unknown as InvoiceObject;
  const details = invoice.parent?.subscription_details;
  const subscriptionId = details?.metadata?.subscriptionId;
  if (!subscriptionId) return null; // an invoice that is not one of our support subscriptions

  await lockSubscription(tx, subscriptionId);
  const sub = await tx.subscription.findUnique({
    where: { id: subscriptionId },
    include: { supporter: { select: { displayName: true } } },
  });
  if (!sub) {
    // Money we cannot attribute: acknowledged (marked processed) but loud, for reconciliation (MR-6).
    logger.warn(`invoice.paid for unknown subscription ${subscriptionId}: event ${event.id}, invoice ${invoice.id}`);
    return null;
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
  if (invoice.amount_paid > 0 && !(await tx.earning.findUnique({ where: { providerRef: invoice.id }, select: { id: true } }))) {
    const split = await splitAt(tx, sub.scope, sub.scopeId, earnedAt);
    await tx.earning.create({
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
  }

  // A second provider subscription paid on a row that is already running elsewhere (two checkouts that
  // both completed): the money is recorded above, the row is left alone, reconciliation sorts it out.
  const providerRef = details?.subscription ?? null;
  if (sub.status !== 'pending' && sub.providerRef && providerRef && sub.providerRef !== providerRef) {
    logger.warn(
      `second provider subscription ${providerRef} paid for active subscription ${sub.id} (${sub.providerRef}): event ${event.id}, invoice ${invoice.id}`,
    );
    return null;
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
  if (reason === 'upgrade' && (providerRef ?? sub.providerRef)) return { kind: 'retag', subscriptionId: sub.id };
  if (sub.status !== 'pending') return null; // the creator hears of a NEW supporter only

  const tier = await tx.supportTier.findUnique({ where: { id: tierId }, select: { name: true } });
  return {
    kind: 'subscription',
    supporterId: sub.supporterId,
    supporterName: sub.supporter.displayName,
    tierName: tier?.name ?? '',
    scope: sub.scope,
    scopeId: sub.scopeId,
  };
}

/**
 * MR-6 (fix round 1): a payout account's own payout to its bank (Connect, `event.account`). Ours is a transfer to that
 * account; the provider then pays the bank. Refused (`payout.failed`): the latest of our payouts paid there before it
 * is flagged and its creator told; the money waits on the payout account, paid again once the bank details are fixed.
 * Paid (`payout.paid`): the earlier flags clear.
 */
async function applyBankPayout(tx: Tx, event: ProviderEvent): Promise<Notice | null> {
  const destinationRef = (event as { account?: string }).account;
  if (!destinationRef) return null;
  const at = new Date(event.created * 1000);
  if (event.type === 'payout.paid') {
    await tx.payout.updateMany({ where: { destinationRef, bankFailedAt: { not: null, lt: at } }, data: { bankFailedAt: null, bankFailureCode: null } });
    return null;
  }
  const bank = event.data.object as { failure_code?: string | null; created?: number };
  const payout = await tx.payout.findFirst({
    where: { destinationRef, status: 'paid', bankFailedAt: null, paidAt: { lte: new Date((bank.created ?? event.created) * 1000) } },
    orderBy: { paidAt: 'desc' },
    select: { id: true, creatorId: true, netCents: true },
  });
  if (!payout) return null;
  await tx.payout.update({ where: { id: payout.id }, data: { bankFailedAt: at, bankFailureCode: bank.failure_code ?? 'unknown' } });
  return { kind: 'payout_failed', creatorId: payout.creatorId, payoutId: payout.id, netCents: payout.netCents };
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
 * another provider subscription. F-16: such a renewal (the first failure, or a provider retry failing again on
 * the past_due row: the relance) is the supporter's notice.
 */
async function applyPaymentFailed(tx: Tx, event: ProviderEvent): Promise<Notice | null> {
  const invoice = event.data.object as unknown as InvoiceObject;
  const details = invoice.parent?.subscription_details;
  const subscriptionId = details?.metadata?.subscriptionId;
  if (!subscriptionId) return null;
  await lockSubscription(tx, subscriptionId);
  const sub = await tx.subscription.findUnique({ where: { id: subscriptionId } });
  const periodEnd = invoice.lines?.data?.[0]?.period?.end;
  if (!sub || (sub.status !== 'active' && sub.status !== 'past_due') || periodEnd === undefined || (details?.subscription && sub.providerRef !== details.subscription)) return null;
  if (sub.currentPeriodEnd && new Date(periodEnd * 1000) <= sub.currentPeriodEnd) return null;
  await tx.subscription.updateMany({ where: { id: sub.id, status: 'active' }, data: { status: 'past_due' } });
  return {
    kind: 'payment_failed',
    supporterId: sub.supporterId,
    scope: sub.scope,
    scopeId: sub.scopeId,
    amountCents: invoice.amount_due ?? 0,
    attempt: invoice.attempt_count ?? 1,
    nextAttemptAt: invoice.next_payment_attempt ?? null,
  };
}

/**
 * MR-4: the provider ended the subscription. A running one becomes cancelled at the provider's time; one
 * the supporter had cancelled keeps its own cancel time. Only the row's own provider subscription counts.
 */
async function applySubscriptionEnded(tx: Tx, event: ProviderEvent): Promise<null> {
  const s = event.data.object as unknown as SubscriptionObject;
  const id = s.metadata?.subscriptionId;
  if (!id) return null;
  await tx.subscription.updateMany({
    where: { id, providerRef: s.id, status: { in: ['active', 'past_due'] } },
    data: { status: 'cancelled', cancelledAt: new Date((s.canceled_at ?? event.created) * 1000) },
  });
  return null;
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
async function applyDonationEvent(tx: Tx, event: ProviderEvent): Promise<Notice | null> {
  const session = event.data.object as unknown as CheckoutSessionObject;
  const donationId = session.metadata?.donationId;
  if (session.mode !== 'payment' || !donationId) return null; // MR-1 subscription checkouts complete too

  if (DONATION_FAILED.includes(event.type)) {
    await tx.donation.updateMany({ where: { id: donationId, status: 'pending' }, data: { status: 'failed', checkoutRef: null } });
    return null;
  }
  if (!DONATION_PAID.includes(event.type) || session.payment_status !== 'paid') return null;

  const providerRef = session.payment_intent ?? session.id;
  const donation = await tx.donation.findUnique({ where: { id: donationId }, include: { donor: { select: { displayName: true } } } });
  if (!donation) {
    logger.warn(`payment for unknown donation ${donationId}: event ${event.id}, payment ${providerRef}`);
    return null;
  }
  const earnedAt = new Date(event.created * 1000);
  const claimed = await tx.donation.updateMany({
    where: { id: donationId, status: { not: 'paid' } },
    data: { status: 'paid', paidAt: earnedAt, providerRef, checkoutRef: null },
  });
  if (claimed.count === 0) return null; // already paid: counted once

  const amountCents = session.amount_total ?? donation.amountCents;
  if (amountCents !== donation.amountCents) {
    logger.warn(`donation ${donationId} paid ${amountCents} for ${donation.amountCents} asked: event ${event.id}, payment ${providerRef}`);
  }
  const split = await splitAt(tx, donation.scope, donation.scopeId, earnedAt);
  await tx.earning.create({
    data: {
      kind: 'donation',
      scope: donation.scope,
      scopeId: donation.scopeId,
      amountCents, // what was actually received
      currency: session.currency ?? 'eur',
      earnedAt,
      providerRef,
      donationId,
      splitId: split.id,
    },
  });
  return {
    kind: 'donation',
    donationId,
    donorId: donation.donorId,
    donorName: donation.donor.displayName,
    amountCents: donation.amountCents,
    scope: donation.scope,
    scopeId: donation.scopeId,
  };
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
