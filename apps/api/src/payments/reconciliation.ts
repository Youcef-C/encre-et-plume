import { Logger } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { PaymentProvider, ProviderMoney } from './payment-provider';
import { RECONCILIATION_KEY, type MetricsService } from '../observability/metrics.service';
import type { QueueService } from '../queue/queue.service';
import type { RedisService } from '../redis/redis.service';

export const DRIFT_KINDS = [
  'earning_missing',
  'earning_amount',
  'payout_missing',
  'payout_amount',
  'payout_unknown',
  'event_unapplied',
  'payout_unsettled',
  'tier_tag',
  'refund_missing',
  'refund_amount',
  'dispute_missing',
] as const;
export type DriftKind = (typeof DRIFT_KINDS)[number];

const DAY_MS = 24 * 3600 * 1000;
const HOUR_MS = 3600 * 1000;
const CHUNK = 1000;
const logger = new Logger('Reconciliation');

const chunks = <T>(xs: T[]) => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, (i + 1) * CHUNK));

/**
 * MR-6 « a reconciliation job catches drift » (CLAUDE.md): yesterday (UTC) in the ledger against the provider's
 * own record of it, once a day.
 * - provider → ledger: every charge of ours the provider took has its Earning, for the same amount; every
 *   payout transfer has its Payout, paid, for the same net amount.
 * - ledger → provider: every payout paid yesterday has its transfer (an hour of margin each side: the row is
 *   marked paid seconds after the transfer). An Earning is only ever written from a signature-verified
 *   provider event, so the earnings are not checked this way round (refunds are MR-7).
 * - refunds (MR-7): every refund the provider made has its Refund, settled, for the same amount. A refund made at the
 *   provider's dashboard on a charge whose provider payment we never learned (a subscription invoice) cannot be matched
 *   by the ledger: it shows here, for a human (no clawback was written for it).
 * - disputes (MR-7 fix round 1): every dispute withdrawal on a charge of ours has its hold here, every reinstatement
 *   (won) its release.
 * - events: provider events stored over an hour ago and never applied (the re-drive is failing on them), and
 *   payouts still in flight two hours on (after 7 days the re-drive stops: this hands them to a human).
 * - tier tags (fix round 1): a subscription that changed tier in the last 7 days (an upgrade's charge, or a
 *   downgrade scheduled) is tagged at the provider with the tier the row bills next; a mismatch (a lost retag)
 *   is counted and its retag queued. Metadata, not money.
 * It ALERTS (F-9 gauge `payments_reconciliation_drift{kind}`, kept in Redis with the run's time so every instance
 * exposes the same run, + an ids-only error log) and never corrects money: a human decides. Null with the fake
 * provider (no ledger of its own to compare).
 * ponytail: one day per run, unpaged reads of a day's rows; per-window paging if a day outgrows memory.
 */
export async function reconcile(
  prisma: Pick<PrismaClient, 'earning' | 'payout' | 'paymentEvent' | 'subscription' | 'refund'>,
  provider: Pick<PaymentProvider, 'moneyBetween' | 'subscriptionTierTag'>,
  metrics?: Pick<MetricsService, 'setReconciliationDrift'>,
  now = new Date(),
  deps: { queue?: Pick<QueueService, 'enqueue'>; redis?: Pick<RedisService, 'set'> } = {},
): Promise<Record<DriftKind, number> | null> {
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const from = new Date(to.getTime() - DAY_MS);
  const money = await provider.moneyBetween(new Date(from.getTime() - HOUR_MS), new Date(to.getTime() + HOUR_MS));
  if (!money) return null;
  const inDay = (m: ProviderMoney) => m.at >= from && m.at < to;
  const found = Object.fromEntries(DRIFT_KINDS.map((k) => [k, [] as string[]])) as Record<DriftKind, string[]>;

  const charges = money.charges.filter(inDay);
  for (const part of chunks(charges)) {
    const rows = await prisma.earning.findMany({ where: { providerRef: { in: part.map((c) => c.ref) } }, select: { providerRef: true, amountCents: true } });
    const recorded = new Map(rows.map((r) => [r.providerRef, r.amountCents]));
    for (const c of part) {
      if (!recorded.has(c.ref)) found.earning_missing.push(c.ref);
      else if (recorded.get(c.ref) !== c.amountCents) found.earning_amount.push(c.ref);
    }
  }

  const transfers = money.transfers.filter((t) => inDay(t) && t.payoutId);
  for (const part of chunks(transfers)) {
    const rows = await prisma.payout.findMany({ where: { providerRef: { in: part.map((t) => t.ref) } }, select: { providerRef: true, netCents: true, status: true } });
    const recorded = new Map(rows.map((r) => [r.providerRef, r]));
    for (const t of part) {
      const p = recorded.get(t.ref);
      if (!p || p.status !== 'paid') found.payout_missing.push(t.ref);
      else if (p.netCents !== t.amountCents) found.payout_amount.push(t.ref);
    }
  }

  const refunds = money.refunds.filter(inDay);
  for (const part of chunks(refunds)) {
    const rows = await prisma.refund.findMany({ where: { providerRef: { in: part.map((r) => r.ref) } }, select: { providerRef: true, amountCents: true, status: true } });
    const recorded = new Map(rows.map((r) => [r.providerRef, r]));
    for (const r of part) {
      const row = recorded.get(r.ref);
      if (!row || row.status !== 'succeeded') found.refund_missing.push(r.ref);
      else if (row.amountCents !== r.amountCents) found.refund_amount.push(r.ref);
    }
  }

  // A withdrawal is held under the dispute's id; a reinstatement released under `<id>_released` (ledger.ts).
  const disputeKey = (d: ProviderMoney) => (d.amountCents < 0 ? d.ref : `${d.ref}_released`);
  const disputes = money.disputes.filter(inDay);
  for (const part of chunks(disputes)) {
    const rows = await prisma.earning.findMany({ where: { providerRef: { in: part.map(disputeKey) } }, select: { providerRef: true, amountCents: true } });
    const recorded = new Set(rows.map((r) => r.providerRef));
    for (const d of part) if (!recorded.has(disputeKey(d))) found.dispute_missing.push(d.ref);
  }

  const known = new Set(money.transfers.map((t) => t.ref));
  const paid = await prisma.payout.findMany({ where: { status: 'paid', paidAt: { gte: from, lt: to } }, select: { id: true, providerRef: true } });
  for (const p of paid) if (!p.providerRef || !known.has(p.providerRef)) found.payout_unknown.push(p.id);

  const unapplied = await prisma.paymentEvent.count({ where: { processedAt: null, receivedAt: { lt: new Date(now.getTime() - HOUR_MS) } } });
  const unsettled = await prisma.payout.count({ where: { status: 'processing', requestedAt: { lt: new Date(now.getTime() - 2 * HOUR_MS) } } });

  // Tier tags: the provider subscriptions that changed tier lately, against the tier each row bills next.
  const changed = await prisma.subscription.findMany({
    where: {
      providerRef: { not: null },
      status: { in: ['active', 'past_due'] },
      OR: [{ nextTierId: { not: null } }, { earnings: { some: { reason: 'upgrade', earnedAt: { gte: new Date(now.getTime() - 7 * DAY_MS) } } } }],
    },
    select: { id: true, providerRef: true, tierId: true, nextTierId: true },
    take: CHUNK,
  });
  for (const sub of changed) {
    const tag = await provider.subscriptionTierTag(sub.providerRef!);
    if (tag === null || tag === (sub.nextTierId ?? sub.tierId)) continue;
    found.tier_tag.push(sub.id);
    await deps.queue?.enqueue('stripe-events', 'subscription-retag', { subscriptionId: sub.id }, { idempotencyKey: `retag-recon-${sub.id}-${now.toISOString().slice(0, 10)}`, attempts: 5, backoffMs: 30_000 });
  }

  const counts: Partial<Record<DriftKind, number>> = { event_unapplied: unapplied, payout_unsettled: unsettled };
  const drift = Object.fromEntries(DRIFT_KINDS.map((k) => [k, counts[k] ?? found[k].length])) as Record<DriftKind, number>;
  for (const k of DRIFT_KINDS) metrics?.setReconciliationDrift(k, drift[k]);
  // AD-12: the ids found (up to 10 per kind) go with it, for the admin « Transactions » view.
  const ids = Object.fromEntries(DRIFT_KINDS.filter((k) => found[k].length).map((k) => [k, found[k].slice(0, 10)]));
  await deps.redis?.set(RECONCILIATION_KEY, JSON.stringify({ at: now.toISOString(), drift, ids }), 'EX', 8 * 24 * 3600);
  const day = from.toISOString().slice(0, 10);
  if (DRIFT_KINDS.some((k) => drift[k] > 0)) {
    // Provider and ledger ids only (RGPD): enough to open each case at the provider and in the database.
    const detail = DRIFT_KINDS.filter((k) => drift[k] > 0).map((k) => `${k}=${drift[k]}${found[k].length ? ` [${found[k].slice(0, 10).join(', ')}]` : ''}`);
    logger.error(`reconciliation drift ${day}: ${detail.join(' ')}`);
  } else {
    logger.log(`reconciliation ${day}: ledger matches the provider (charges=${charges.length} transfers=${transfers.length})`);
  }
  return drift;
}
