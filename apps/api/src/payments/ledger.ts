import type { Prisma } from '@prisma/client';
import type { ProviderEvent } from './payment-provider';

type Tx = Prisma.TransactionClient;

export interface Share {
  accountId: string;
  pct: number;
}

/** What the processor needs after commit to tell the creator (first activation only). */
export interface Activation {
  supporterId: string;
  supporterName: string;
  tierName: string;
  scope: string;
  scopeId: string;
}

/**
 * Who shares a scope's revenue RIGHT NOW: a project's CURRENT members holding a share (a retired
 * WorkCreator keeps its credit and its past earnings, not future revenue — CS-10), a profile its owner
 * alone. A project split that does not total 100 % is never guessed at: the job fails, retries, then
 * dead-letters for a human (money already received stays in PaymentEvent and is re-applied once fixed).
 */
async function liveShares(tx: Tx, scope: string, scopeId: string): Promise<Share[]> {
  if (scope === 'profile') return [{ accountId: scopeId, pct: 100 }];
  const rows = await tx.workCreator.findMany({
    where: { workId: scopeId, retiredAt: null, sharePct: { gt: 0 } },
    select: { accountId: true, sharePct: true },
    orderBy: { accountId: 'asc' },
  });
  const shares = rows.map((r) => ({ accountId: r.accountId, pct: r.sharePct }));
  if (shares.reduce((sum, s) => sum + s.pct, 0) !== 100) {
    throw new Error(`revenue split of ${scope} ${scopeId} does not total 100 %`);
  }
  return shares;
}

// By value: JSONB hands the keys back in its own order.
const sameShares = (a: Share[], b: Share[]) =>
  a.length === b.length && a.every((s, i) => s.accountId === b[i].accountId && s.pct === b[i].pct);

/**
 * CLAUDE.md « Revenue is attributed when EARNED »: the RevenueSplit version in force, appended when the
 * live split moved since the last version. Versions are never updated or deleted, so what an earning
 * points at can never be rewritten by a later split change, revocation or departure.
 *
 * ponytail: the version is snapshotted when the worker applies the payment (normally seconds after it);
 * a split change landing inside that queue lag is attributed to the new split. Upgrade path: once CS-10
 * proposals write a version at acceptance time, pick the version effective at `earnedAt` here instead.
 */
export async function splitInForce(tx: Tx, scope: string, scopeId: string) {
  const shares = await liveShares(tx, scope, scopeId);
  const latest = await tx.revenueSplit.findFirst({ where: { scope, scopeId }, orderBy: { version: 'desc' } });
  if (latest && sameShares(latest.shares as unknown as Share[], shares)) return latest;
  // A concurrent append of the same version hits @@unique([scope, scopeId, version]): the transaction
  // rolls back and the job retries against the version the other one wrote.
  return tx.revenueSplit.create({
    data: { scope, scopeId, version: (latest?.version ?? 0) + 1, shares: shares as unknown as Prisma.InputJsonValue },
  });
}

interface InvoiceObject {
  id: string;
  amount_paid: number;
  currency: string;
  parent?: { subscription_details?: { subscription?: string; metadata?: { subscriptionId?: string } | null } | null } | null;
  lines?: { data?: { period?: { end?: number } }[] };
}

/**
 * Applies one verified provider event inside the caller's transaction. MR-1 handles `invoice.paid`
 * (the first charge and every renewal): one Earning per invoice against the split in force, and the
 * subscription active until the paid period ends. Other events are acknowledged and ignored until the
 * story that needs them (MR-4: cancellations, failed payments) handles them.
 */
export async function applyPaymentEvent(tx: Tx, event: ProviderEvent): Promise<Activation | null> {
  if (event.type !== 'invoice.paid') return null;
  const invoice = event.data.object as unknown as InvoiceObject;
  const details = invoice.parent?.subscription_details;
  const subscriptionId = details?.metadata?.subscriptionId;
  if (!subscriptionId) return null; // an invoice that is not one of our support subscriptions

  const sub = await tx.subscription.findUnique({
    where: { id: subscriptionId },
    include: { supporter: { select: { displayName: true } }, tier: { select: { name: true } } },
  });
  if (!sub) return null;

  const earnedAt = new Date(event.created * 1000);
  // Second idempotency key: the invoice id. A charge is counted once, whatever event redelivers it.
  if (invoice.amount_paid > 0 && !(await tx.earning.findUnique({ where: { providerRef: invoice.id }, select: { id: true } }))) {
    const split = await splitInForce(tx, sub.scope, sub.scopeId);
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

  const periodEnd = invoice.lines?.data?.[0]?.period?.end;
  await tx.subscription.update({
    where: { id: sub.id },
    data: {
      status: 'active',
      providerRef: details?.subscription ?? sub.providerRef,
      startedAt: sub.startedAt ?? earnedAt,
      ...(periodEnd !== undefined && { currentPeriodEnd: new Date(periodEnd * 1000) }),
    },
  });

  return sub.status === 'active'
    ? null
    : { supporterId: sub.supporterId, supporterName: sub.supporter.displayName, tierName: sub.tier.name, scope: sub.scope, scopeId: sub.scopeId };
}
