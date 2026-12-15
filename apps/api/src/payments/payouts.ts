import { ConflictException } from '@nestjs/common';
import { Prisma, type Payout, type PrismaClient } from '@prisma/client';
import { PAYOUT_MIN_CENTS, payoutAvailableBefore, payoutBreakdown, payoutPeriodLabel, type PayoutRow } from '@encre-et-plume/shared';
import type { QueueService } from '../queue/queue.service';
import { SWEEP_PAGE, afterCursor, sweepPaged } from '../maintenance/sweep';
import { enqueueRefund } from './refunds';

type Db = Pick<PrismaClient, '$queryRaw'>;
type Tx = Prisma.TransactionClient;

/** The `payouts` queue: one payout's transfer, the monthly run, the dead-letter re-drive, the reconciliation. */
export const PAYOUT_JOB = 'payout';
export const PAYOUT_RUN_JOB = 'payout-run';
export const MONEY_REDRIVE_JOB = 'money-redrive';
export const RECONCILE_JOB = 'reconcile';

export interface UnpaidShare {
  earningId: string;
  cents: number;
  earnedAt: Date;
}

/**
 * My share of every earning not paid to me yet, under the split version RECORDED ON the earning (never the
 * live split: CLAUDE.md « attributed when EARNED »). Each earning is split among ALL the payees its version
 * names by largest remainder (ties to the smaller account id), so its shares add up to it exactly, whoever
 * is paid first. Earnings of my page, and of every work I hold or held a credit on (a credit is retired,
 * never deleted, so this finds every version that can name me). `before`: earned strictly before it.
 * MR-7: a refund or a dispute hold is an entry that reverses an earning (negative, its own split version): split the
 * same way on its absolute amount, so a full refund cancels each payee's share to the cent. It counts as of its
 * ORIGINAL earning's date: a refund of a share still « en attente » cancels it there, and one of a share already
 * available or paid out is due at once (deducted from my next payout, never outrun by a withdrawal).
 * ponytail: re-reads every earning of mine each time (anti-join on PayoutItem); a settled-through watermark
 * per account if a creator ever holds hundreds of thousands.
 */
export function unpaidShares(db: Db, accountId: string, before?: Date): Promise<UnpaidShare[]> {
  return db.$queryRaw<UnpaidShare[]>`
    WITH part AS (
      SELECT e.id, abs(e."amountCents") AS amt, sign(e."amountCents")::int AS sgn, COALESCE(o."earnedAt", e."earnedAt") AS "earnedAt",
        x->>'accountId' AS acc,
        (abs(e."amountCents") * (x->>'pct')::int) / 100 AS base,
        (abs(e."amountCents") * (x->>'pct')::int) % 100 AS rem
      FROM "Earning" e
      LEFT JOIN "Earning" o ON o.id = e."reversesId"
      JOIN "RevenueSplit" rs ON rs.id = e."splitId"
      CROSS JOIN LATERAL jsonb_array_elements(rs.shares) x
      WHERE ((e.scope = 'profile' AND e."scopeId" = ${accountId}::uuid)
          OR (e.scope = 'project' AND e."scopeId" IN (SELECT "workId" FROM "WorkCreator" WHERE "accountId" = ${accountId}::uuid)))
        AND COALESCE(o."earnedAt", e."earnedAt") < ${before ?? new Date('9999-01-01')}
        AND NOT EXISTS (SELECT 1 FROM "PayoutItem" pi WHERE pi."earningId" = e.id AND pi."accountId" = ${accountId}::uuid)
    ), ranked AS (
      SELECT *, amt - SUM(base) OVER (PARTITION BY id) AS leftover, ROW_NUMBER() OVER (PARTITION BY id ORDER BY rem DESC, acc COLLATE "C") AS rk
      FROM part
    )
    SELECT id AS "earningId", "earnedAt", (sgn * (base + CASE WHEN rk <= leftover THEN 1 ELSE 0 END))::int AS cents
    FROM ranked
    WHERE acc = ${accountId} AND base + CASE WHEN rk <= leftover THEN 1 ELSE 0 END > 0
    ORDER BY "earnedAt", id`;
}

/**
 * Settles my unpaid shares into a payout (`processing`), in the caller's transaction: the shares become its
 * items (an earning's share is paid once: unique per earning and payee), and only one payout may be in
 * flight per creator (partial unique index): a concurrent one fails here with a 409 and rolls back.
 * `expectCents`: the gross the person confirmed must still be the balance. Null under the minimum.
 * The seam AD-12 hangs an admin payout freeze on.
 */
export async function createPayout(
  tx: Tx,
  accountId: string,
  opts: { before?: Date; expectCents?: number; destinationRef: string | null },
): Promise<Payout | null> {
  const shares = await unpaidShares(tx, accountId, opts.before);
  const gross = shares.reduce((sum, s) => sum + s.cents, 0);
  if (opts.expectCents !== undefined && gross !== opts.expectCents) throw new ConflictException('Votre solde a changé : vérifiez le nouveau montant.');
  if (gross < PAYOUT_MIN_CENTS) return null;
  try {
    const payout = await tx.payout.create({
      data: {
        creatorId: accountId,
        periodStart: shares[0].earnedAt,
        periodEnd: shares[shares.length - 1].earnedAt,
        ...payoutBreakdown(gross),
        destinationRef: opts.destinationRef,
      },
    });
    await tx.payoutItem.createMany({ data: shares.map((s) => ({ payoutId: payout.id, earningId: s.earningId, accountId, amountCents: s.cents })) });
    return payout;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw inFlight();
    throw e;
  }
}

export const inFlight = () => new ConflictException('Un versement est déjà en cours.');

/** The provider refused it for good: failed, and its shares go back to the balance (nothing was transferred). */
export async function failPayout(db: Pick<PrismaClient, '$transaction'>, payoutId: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const { count } = await tx.payout.updateMany({ where: { id: payoutId, status: 'processing' }, data: { status: 'failed' } });
    if (count) await tx.payoutItem.deleteMany({ where: { payoutId } });
  });
}

/**
 * The transfer, queued. Keyed by the payout (re-queueing is a no-op); a re-drive passes a time bucket for a
 * FRESH key, because a job that exhausted its retries keeps its id in the failed set.
 */
export function enqueuePayout(queue: Pick<QueueService, 'enqueue'>, payoutId: string, redrive?: number): Promise<void> {
  const idempotencyKey = redrive === undefined ? `payout-${payoutId}` : `payout-${payoutId}-redrive-${redrive}`;
  return queue.enqueue('payouts', PAYOUT_JOB, { payoutId }, { idempotencyKey, ...PAYOUT_RETRY });
}
/** 8 attempts, 30 s doubling: a payout job's retries end within ~64 minutes. */
const PAYOUT_RETRY = { attempts: 8, backoffMs: 30_000 };
const MIN_MS = 60_000;
/** An event's own retries (5 attempts from 2 s) end within a minute: re-driven after 10. */
const EVENT_WAIT_MS = 10 * MIN_MS;
/** A payout job may back off for ~64 minutes: never doubled before 70 (from its request or its last re-drive). */
const PAYOUT_WAIT_MS = 70 * MIN_MS;
/** Ruling (fix round 1): after 7 days the sweep stops; the reconciliation's alert hands it to a human. */
const REDRIVE_MAX_AGE_MS = 7 * 24 * 60 * MIN_MS;

/**
 * The dead-letter re-drive (every 10 minutes). BullMQ keeps a job that exhausted its retries under its id, so
 * re-queueing the same key is a silent no-op: payment events still unapplied and payouts still in flight are
 * queued again under a FRESH key (`…-redrive-<n>`, n counted on the row, claimed by a guarded update so two
 * sweeps never double one). Bounded: each waits out its own job's retries first, the least recently re-driven
 * go first (poison rows cannot starve newer ones), and nothing older than 7 days. The money writes stay
 * idempotent through the database (the event claim on processedAt; the payout's status guard, the provider key).
 * MR-7: refunds still pending, like payouts (the refund's status guard and the provider's key per refund id).
 * `eventIds` / `payoutIds` / `refundIds` narrow it (tests on the shared database).
 */
export async function redriveMoney(
  prisma: Pick<PrismaClient, 'paymentEvent' | 'payout' | 'refund'>,
  queue: Pick<QueueService, 'enqueue'>,
  opts: { now?: Date; take?: number; eventIds?: string[]; payoutIds?: string[]; refundIds?: string[] } = {},
): Promise<{ events: number; payouts: number; refunds: number }> {
  const now = (opts.now ?? new Date()).getTime();
  const take = opts.take ?? SWEEP_PAGE;
  const waited = (ms: number) => [{ redrivenAt: null }, { redrivenAt: { lt: new Date(now - ms) } }];
  const [events, payouts, refunds] = await Promise.all([
    prisma.paymentEvent.findMany({
      where: {
        processedAt: null,
        receivedAt: { lt: new Date(now - EVENT_WAIT_MS), gte: new Date(now - REDRIVE_MAX_AGE_MS) },
        OR: waited(EVENT_WAIT_MS),
        ...(opts.eventIds && { eventId: { in: opts.eventIds } }),
      },
      select: { eventId: true, type: true, redriveCount: true },
      orderBy: [{ redrivenAt: { sort: 'asc', nulls: 'first' } }, { receivedAt: 'asc' }],
      take,
    }),
    prisma.payout.findMany({
      where: {
        status: 'processing',
        requestedAt: { lt: new Date(now - PAYOUT_WAIT_MS), gte: new Date(now - REDRIVE_MAX_AGE_MS) },
        OR: waited(PAYOUT_WAIT_MS),
        ...(opts.payoutIds && { id: { in: opts.payoutIds } }),
      },
      select: { id: true, redriveCount: true },
      orderBy: [{ redrivenAt: { sort: 'asc', nulls: 'first' } }, { requestedAt: 'asc' }],
      take,
    }),
    prisma.refund.findMany({
      where: {
        status: 'pending',
        createdAt: { lt: new Date(now - PAYOUT_WAIT_MS), gte: new Date(now - REDRIVE_MAX_AGE_MS) },
        OR: waited(PAYOUT_WAIT_MS),
        ...(opts.refundIds && { id: { in: opts.refundIds } }),
      },
      select: { id: true, redriveCount: true },
      orderBy: [{ redrivenAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
      take,
    }),
  ]);
  const at = new Date(now);
  let e = 0;
  for (const ev of events) {
    const n = ev.redriveCount + 1;
    const { count } = await prisma.paymentEvent.updateMany({ where: { eventId: ev.eventId, redriveCount: ev.redriveCount }, data: { redriveCount: n, redrivenAt: at } });
    if (!count) continue; // another sweep took it
    await queue.enqueue('stripe-events', ev.type, { eventId: ev.eventId }, { idempotencyKey: `${ev.eventId}-redrive-${n}`, attempts: 5, backoffMs: 2000 });
    e++;
  }
  let p = 0;
  for (const po of payouts) {
    const n = po.redriveCount + 1;
    const { count } = await prisma.payout.updateMany({ where: { id: po.id, redriveCount: po.redriveCount, status: 'processing' }, data: { redriveCount: n, redrivenAt: at } });
    if (!count) continue;
    await enqueuePayout(queue, po.id, n);
    p++;
  }
  let r = 0;
  for (const rf of refunds) {
    const n = rf.redriveCount + 1;
    const { count } = await prisma.refund.updateMany({ where: { id: rf.id, redriveCount: rf.redriveCount, status: 'pending' }, data: { redriveCount: n, redrivenAt: at } });
    if (!count) continue;
    await enqueueRefund(queue, rf.id, n);
    r++;
  }
  return { events: e, payouts: p, refunds: r };
}

/**
 * The automatic payout (the 1st of each month): every verified method's unpaid shares earned BEFORE the month
 * began (this month's wait for the next run), settled and queued like a withdrawal. Under the minimum, or with a
 * payout in flight, it waits. Idempotent by the data: run twice, the second finds nothing unpaid.
 * @returns how many payouts it made.
 */
export async function runScheduledPayouts(
  prisma: Pick<PrismaClient, 'payoutMethod' | '$transaction'>,
  queue: Pick<QueueService, 'enqueue'>,
  where: Prisma.PayoutMethodWhereInput = {},
  now = new Date(),
): Promise<number> {
  // Earned before the month began AND at least 7 days ago (« En attente » until then).
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const available = payoutAvailableBefore(now);
  const before = available < monthStart ? available : monthStart;
  return sweepPaged(
    (cursor) =>
      prisma.payoutMethod.findMany({
        where: { ...where, verified: true, ...afterCursor(cursor) },
        select: { id: true, accountId: true, providerRef: true },
        orderBy: { id: 'asc' },
        take: SWEEP_PAGE,
      }),
    async (methods) => {
      let made = 0;
      for (const m of methods) {
        const payout = await prisma
          .$transaction((tx) => createPayout(tx, m.accountId, { before, destinationRef: m.providerRef }))
          .catch((e: unknown) => {
            if (e instanceof ConflictException) return null; // one in flight already: the next run
            throw e;
          });
        if (!payout) continue;
        await enqueuePayout(queue, payout.id);
        made++;
      }
      return made;
    },
  );
}

export function toPayoutRow(p: Payout): PayoutRow {
  return {
    id: p.id,
    periodLabel: payoutPeriodLabel(p.periodStart, p.periodEnd),
    periodStart: p.periodStart.toISOString(),
    periodEnd: p.periodEnd.toISOString(),
    grossCents: p.grossCents,
    commissionCents: p.commissionCents,
    vatCents: p.vatCents,
    netCents: p.netCents,
    status: p.status === 'processing' ? 'upcoming' : p.bankFailedAt ? 'bank_failed' : (p.status as 'paid' | 'failed'),
    requestedAt: p.requestedAt.toISOString(),
    paidAt: p.paidAt?.toISOString() ?? null,
  };
}
