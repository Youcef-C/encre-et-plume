import { Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { ProviderEvent } from './payment-provider';

type Tx = Prisma.TransactionClient;

export interface Share {
  accountId: string;
  pct: number;
}

/** What the processor needs after commit to tell the creator: a first activation, or a paid donation. */
export type Notice =
  | { kind: 'subscription'; supporterId: string; supporterName: string; tierName: string; scope: string; scopeId: string }
  | { kind: 'donation'; donationId: string; donorId: string; donorName: string; amountCents: number; scope: string; scopeId: string };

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

async function appendIfMoved(tx: Tx, scope: string, scopeId: string, shares: Share[]) {
  const latest = await tx.revenueSplit.findFirst({ where: { scope, scopeId }, orderBy: { version: 'desc' } });
  if (latest && sameShares(latest.shares as unknown as Share[], shares)) return latest;
  // A concurrent append of the same version hits @@unique([scope, scopeId, version]): the transaction
  // rolls back (a payment job retries; a CS-10 change answers an error and can be redone).
  return tx.revenueSplit.create({
    data: { scope, scopeId, version: (latest?.version ?? 0) + 1, shares: shares as unknown as Prisma.InputJsonValue },
  });
}

/**
 * CLAUDE.md « Revenue is attributed when EARNED »: RevenueSplit is append-only and versioned AT EVERY
 * SPLIT CHANGE. CS-10 calls this inside each of its own split-writing transactions (project create,
 * revoke, share update) BEFORE and AFTER the mutation: « before » pins the split that was in force
 * (a legacy project gets its first version here), « after » the new one, both with the change's time.
 * Lenient on purpose: a project whose shares do not total 100 % gets no version rather than a failed
 * membership change (a payment on it then fails loudly instead, see splitAt).
 */
export async function snapshotSplit(tx: Tx, scope: string, scopeId: string) {
  const shares = await liveShares(tx, scope, scopeId);
  return shares && appendIfMoved(tx, scope, scopeId, shares);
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
  currency: string;
  parent?: {
    subscription_details?: { subscription?: string; metadata?: { subscriptionId?: string; tierId?: string } | null } | null;
  } | null;
  lines?: { data?: { period?: { end?: number } }[] };
}

const logger = new Logger('PaymentLedger');

/**
 * Applies one verified provider event inside the caller's transaction. Logs carry ids only (RGPD).
 * - `invoice.paid` (MR-1: the first charge and every renewal): one Earning per invoice against the split
 *   in force when it was earned, and the subscription active on the tier the checkout was for.
 * - a one-off checkout (MR-3 donation): paid → the donation and its Earning; expired / failed → failed.
 * Other events are acknowledged and ignored until the story that needs them (MR-4) handles them.
 */
export async function applyPaymentEvent(tx: Tx, event: ProviderEvent): Promise<Notice | null> {
  if (event.type.startsWith('checkout.session.')) return applyDonationEvent(tx, event);
  if (event.type !== 'invoice.paid') return null;
  const invoice = event.data.object as unknown as InvoiceObject;
  const details = invoice.parent?.subscription_details;
  const subscriptionId = details?.metadata?.subscriptionId;
  if (!subscriptionId) return null; // an invoice that is not one of our support subscriptions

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
        splitId: split.id,
      },
    });
  }

  // A second provider subscription paid on a row that is already active elsewhere (two checkouts that
  // both completed): the money is recorded above, the row is left alone, reconciliation sorts it out.
  const providerRef = details?.subscription ?? null;
  if (sub.status === 'active' && sub.providerRef && providerRef && sub.providerRef !== providerRef) {
    logger.warn(
      `second provider subscription ${providerRef} paid for active subscription ${sub.id} (${sub.providerRef}): event ${event.id}, invoice ${invoice.id}`,
    );
    return null;
  }

  // The tier THIS checkout was for (the pending row may have been re-pointed by a later checkout).
  const tierId = details?.metadata?.tierId ?? sub.tierId;
  const periodEnd = invoice.lines?.data?.[0]?.period?.end;
  await tx.subscription.update({
    where: { id: sub.id },
    data: {
      status: 'active',
      tierId,
      providerRef: providerRef ?? sub.providerRef,
      checkoutRef: null,
      startedAt: sub.startedAt ?? earnedAt,
      ...(periodEnd !== undefined && { currentPeriodEnd: new Date(periodEnd * 1000) }),
    },
  });
  if (sub.status === 'active') return null;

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
