import { Logger } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { PaymentProvider, ProviderMoney } from './payment-provider';
import type { MetricsService } from '../observability/metrics.service';

export const DRIFT_KINDS = ['earning_missing', 'earning_amount', 'payout_missing', 'payout_amount', 'payout_unknown', 'event_unapplied'] as const;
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
 * - events: provider events stored over an hour ago and never applied (the re-drive is failing on them).
 * It ALERTS (F-9 gauge `payments_reconciliation_drift{kind}` + an ids-only error log) and never corrects
 * money: a human decides. Null with the fake provider (no ledger of its own to compare).
 * ponytail: one day per run, unpaged reads of a day's rows; per-window paging if a day outgrows memory.
 */
export async function reconcile(
  prisma: Pick<PrismaClient, 'earning' | 'payout' | 'paymentEvent'>,
  provider: Pick<PaymentProvider, 'moneyBetween'>,
  metrics?: Pick<MetricsService, 'setReconciliationDrift'>,
  now = new Date(),
): Promise<Record<DriftKind, number> | null> {
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const from = new Date(to.getTime() - DAY_MS);
  const money = await provider.moneyBetween(new Date(from.getTime() - HOUR_MS), new Date(to.getTime() + HOUR_MS));
  if (!money) return null;
  const inDay = (m: ProviderMoney) => m.at >= from && m.at < to;
  const found: Record<DriftKind, string[]> = { earning_missing: [], earning_amount: [], payout_missing: [], payout_amount: [], payout_unknown: [], event_unapplied: [] };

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

  const known = new Set(money.transfers.map((t) => t.ref));
  const paid = await prisma.payout.findMany({ where: { status: 'paid', paidAt: { gte: from, lt: to } }, select: { id: true, providerRef: true } });
  for (const p of paid) if (!p.providerRef || !known.has(p.providerRef)) found.payout_unknown.push(p.id);

  const unapplied = await prisma.paymentEvent.count({ where: { processedAt: null, receivedAt: { lt: new Date(now.getTime() - HOUR_MS) } } });

  const drift = Object.fromEntries(DRIFT_KINDS.map((k) => [k, k === 'event_unapplied' ? unapplied : found[k].length])) as Record<DriftKind, number>;
  for (const k of DRIFT_KINDS) metrics?.setReconciliationDrift(k, drift[k]);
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
