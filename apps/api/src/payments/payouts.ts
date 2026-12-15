import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Prisma, type Payout, type PrismaClient } from '@prisma/client';
import { PAYOUTS_FROZEN_MESSAGE, PAYOUT_MIN_CENTS, nextPayoutDate, payoutAvailableBefore, payoutBreakdown, payoutPeriodLabel, type PayoutRow } from '@encre-et-plume/shared';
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
  /** The earning whose share this is; null for a balance adjustment. */
  earningId: string | null;
  /** AD-12: a manual correction of my balance (available at once, whatever its date). */
  adjustmentId: string | null;
  cents: number;
  earnedAt: Date;
}

/**
 * My share of every earning not paid to me yet, under the split version RECORDED ON the earning (never the
 * live split: CLAUDE.md « attributed when EARNED »). Each earning is split among ALL the payees its version
 * names by largest remainder (ties to the smaller account id), so its shares add up to it exactly, whoever
 * is paid first. Earnings of my page, and of every work I hold or held a credit on (a credit is retired,
 * never deleted, so this finds every version that can name me). `before`: earned strictly before it.
 * MR-7: a refund, a dispute hold or its release is an entry that reverses an earning (its own split version). Fix round
 * 1: its shares are the allocation of the CUMULATIVE amount reversed so far (this entry included) minus the allocation of
 * what was reversed before it, both by largest remainder on the original's version: several partial refunds take from
 * each payee exactly its share of their total (rounding never makes one payee pay another's cent), and a full refund
 * cancels each share to the cent. It counts as of its ORIGINAL earning's date: a refund of a share still « en attente »
 * cancels it there, one of a share already available or paid out is due at once (deducted from my next payout, never
 * outrun by a withdrawal).
 * AD-12: plus every balance adjustment of mine not paid out yet (± cents, dated when made), available at once: the
 * 7-day wait is the provider's card availability, which an admin's correction does not have (`before` skips them).
 * ponytail: re-reads every earning of mine each time (anti-join on PayoutItem); a settled-through watermark
 * per account if a creator ever holds hundreds of thousands.
 */
export function unpaidShares(db: Db, accountId: string, before?: Date): Promise<UnpaidShare[]> {
  return db.$queryRaw<UnpaidShare[]>`
    WITH scoped AS (
      SELECT e.id, e."splitId", COALESCE(o."earnedAt", e."earnedAt") AS "earnedAt",
        -- hi / lo: what this entry moves, as the difference of two cumulative amounts (an earning: its amount and 0). In
        -- creation order (UUIDv7 ids): an entry's allocation never moves once it exists, whatever time a late event reports.
        CASE WHEN e."reversesId" IS NULL THEN e."amountCents"
             ELSE SUM(e."amountCents") OVER (PARTITION BY e."reversesId" ORDER BY e.id) END AS hi,
        CASE WHEN e."reversesId" IS NULL THEN 0
             ELSE SUM(e."amountCents") OVER (PARTITION BY e."reversesId" ORDER BY e.id) - e."amountCents" END AS lo
      FROM "Earning" e
      LEFT JOIN "Earning" o ON o.id = e."reversesId"
      WHERE (e.scope = 'profile' AND e."scopeId" = ${accountId}::uuid)
         OR (e.scope = 'project' AND e."scopeId" IN (SELECT "workId" FROM "WorkCreator" WHERE "accountId" = ${accountId}::uuid))
    ), todo AS (
      SELECT * FROM scoped s
      WHERE s."earnedAt" < ${before ?? new Date('9999-01-01')}
        AND NOT EXISTS (SELECT 1 FROM "PayoutItem" pi WHERE pi."earningId" = s.id AND pi."accountId" = ${accountId}::uuid)
    ), part AS (
      SELECT t.id, t."earnedAt", v.k, v.amt, sh->>'accountId' AS acc,
        (abs(v.amt) * (sh->>'pct')::int) / 100 AS base,
        (abs(v.amt) * (sh->>'pct')::int) % 100 AS rem
      FROM todo t
      JOIN "RevenueSplit" rs ON rs.id = t."splitId"
      CROSS JOIN LATERAL (VALUES (1, t.hi), (-1, t.lo)) v(k, amt)
      CROSS JOIN LATERAL jsonb_array_elements(rs.shares) sh
    ), ranked AS (
      SELECT *, abs(amt) - SUM(base) OVER (PARTITION BY id, k) AS leftover, ROW_NUMBER() OVER (PARTITION BY id, k ORDER BY rem DESC, acc COLLATE "C") AS rk
      FROM part
    ), mine AS (
      SELECT id AS "earningId", NULL::uuid AS "adjustmentId", "earnedAt", SUM(k * sign(amt) * (base + CASE WHEN rk <= leftover THEN 1 ELSE 0 END))::int AS cents
      FROM ranked
      WHERE acc = ${accountId}
      GROUP BY id, "earnedAt"
      HAVING SUM(k * sign(amt) * (base + CASE WHEN rk <= leftover THEN 1 ELSE 0 END)) <> 0
      UNION ALL
      SELECT NULL::uuid, a.id, a."createdAt", a."amountCents"
      FROM "BalanceAdjustment" a
      WHERE a."creatorId" = ${accountId}::uuid
        AND NOT EXISTS (SELECT 1 FROM "PayoutItem" pi WHERE pi."adjustmentId" = a.id)
    )
    SELECT * FROM mine ORDER BY "earnedAt", COALESCE("earningId", "adjustmentId")`;
}

/**
 * AD-12: the payee's row lock, taken by every transaction that makes a payout (createPayout) and by a freeze or its
 * lifting: a withdrawal never commits after a freeze that it did not see. `FOR NO KEY UPDATE`: rows that merely point at
 * the account (an FK check's KEY SHARE) are not blocked. A row lock, not a session advisory lock (PgBouncer).
 */
export async function lockPayee(tx: Tx, accountId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Account" WHERE id = ${accountId}::uuid FOR NO KEY UPDATE`;
}

/** The revenue shares (the commission's base) and the adjustments (paid as they are) of a set of unpaid shares. */
export function splitShares(shares: Pick<UnpaidShare, 'cents' | 'adjustmentId'>[]): { revenueCents: number; adjustmentCents: number } {
  let revenueCents = 0;
  let adjustmentCents = 0;
  for (const s of shares) {
    if (s.adjustmentId) adjustmentCents += s.cents;
    else revenueCents += s.cents;
  }
  return { revenueCents, adjustmentCents };
}

/**
 * Settles my unpaid shares into a payout (`processing`), in the caller's transaction: the shares become its
 * items (an earning's share is paid once: unique per earning and payee), and only one payout may be in
 * flight per creator (partial unique index): a concurrent one fails here with a 409 and rolls back.
 * `expectCents`: the balance the person confirmed must still be the balance. Null under the minimum.
 * AD-12: no payout while an admin froze them (403, under the payee lock); the shares keep accruing. The commission and
 * its VAT are on the revenue shares only; the adjustments are paid as they are. Null when that would pay nothing.
 */
export async function createPayout(
  tx: Tx,
  accountId: string,
  opts: { before?: Date; expectCents?: number; destinationRef: string | null },
): Promise<Payout | null> {
  await lockPayee(tx, accountId);
  if (await tx.payoutFreeze.findUnique({ where: { accountId }, select: { accountId: true } })) throw new ForbiddenException(PAYOUTS_FROZEN_MESSAGE);
  const shares = await unpaidShares(tx, accountId, opts.before);
  const { revenueCents, adjustmentCents } = splitShares(shares);
  const total = revenueCents + adjustmentCents;
  if (opts.expectCents !== undefined && total !== opts.expectCents) throw new ConflictException('Votre solde a changé : vérifiez le nouveau montant.');
  const breakdown = payoutBreakdown(revenueCents, adjustmentCents);
  // ponytail: a large negative adjustment against revenue near the minimum could leave nothing to pay: it waits.
  if (total < PAYOUT_MIN_CENTS || breakdown.netCents <= 0) return null;
  try {
    const payout = await tx.payout.create({
      data: {
        creatorId: accountId,
        periodStart: shares[0].earnedAt,
        periodEnd: shares[shares.length - 1].earnedAt,
        ...breakdown,
        destinationRef: opts.destinationRef,
      },
    });
    await tx.payoutItem.createMany({
      data: shares.map((s) => ({ payoutId: payout.id, earningId: s.earningId, adjustmentId: s.adjustmentId, accountId, amountCents: s.cents })),
    });
    return payout;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw inFlight();
    throw e;
  }
}

export const inFlight = () => new ConflictException('Un versement est déjà en cours.');

/** The provider refused it for good: failed, and its shares go back to the balance (nothing was transferred). */
/** True when THIS call failed it (false: it was paid or failed already). */
export async function failPayout(db: Pick<PrismaClient, '$transaction'>, payoutId: string): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const { count } = await tx.payout.updateMany({ where: { id: payoutId, status: 'processing' }, data: { status: 'failed' } });
    if (count) await tx.payoutItem.deleteMany({ where: { payoutId } });
    return count > 0;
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
 * AD-12 backstop: a payout parked (« held ») whose creator is no longer frozen (a park that landed just after the
 * unfreeze) goes back to `processing` under a fresh key; one blocked by another payout in flight waits for the next sweep.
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
  const unfrozen = { status: 'held', creator: { payoutFreeze: null } } satisfies Prisma.PayoutWhereInput;
  const [events, payouts, refunds, parked] = await Promise.all([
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
        creator: { payoutFreeze: null }, // AD-12: a frozen creator's payout is parked by pay(), never re-driven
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
    prisma.payout.findMany({
      where: { ...unfrozen, ...(opts.payoutIds && { id: { in: opts.payoutIds } }) },
      select: { id: true, redriveCount: true },
      orderBy: { requestedAt: 'asc' },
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
  for (const po of parked) {
    const n = po.redriveCount + 1;
    try {
      const { count } = await prisma.payout.updateMany({ where: { id: po.id, redriveCount: po.redriveCount, ...unfrozen }, data: { status: 'processing', redriveCount: n, redrivenAt: at } });
      if (!count) continue; // frozen again, or another sweep took it
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue; // another payout is in flight: next sweep
      throw e;
    }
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
 * began (this month's wait for the next run), settled and queued like a withdrawal. Under the minimum, with a
 * payout in flight, or frozen by an admin (AD-12), it waits. Idempotent by the data: run twice, the second finds nothing unpaid.
 * @returns how many payouts it made.
 */
export async function runScheduledPayouts(
  prisma: Pick<PrismaClient, 'payoutMethod' | '$transaction'>,
  queue: Pick<QueueService, 'enqueue'>,
  where: Prisma.PayoutMethodWhereInput = {},
  now = new Date(),
): Promise<number> {
  const before = scheduledCutoff(now);
  return sweepPaged(
    (cursor) =>
      prisma.payoutMethod.findMany({
        where: { ...where, verified: true, account: { payoutFreeze: null }, ...afterCursor(cursor) },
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
            if (e instanceof ConflictException || e instanceof ForbiddenException) return null; // one in flight, or frozen since the read: the next run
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

/** The monthly run settles what was earned before the month began AND at least 7 days ago (« En attente » until then). */
export function scheduledCutoff(now = new Date()): Date {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const available = payoutAvailableBefore(now);
  return available < monthStart ? available : monthStart;
}

/**
 * AD-12 « Versements »: what the next monthly run would pay if it ran now, with the same selection as
 * runScheduledPayouts (verified methods; frozen, in-flight and under-the-minimum creators counted apart). Writes nothing.
 * ponytail: one unpaidShares per verified method, paged; a stored projection if creators reach the thousands.
 */
export async function projectScheduledPayouts(
  prisma: Pick<PrismaClient, 'payoutMethod' | 'payout' | 'payoutFreeze' | '$queryRaw'>,
  now = new Date(),
  where: Prisma.PayoutMethodWhereInput = {},
) {
  const before = scheduledCutoff(now);
  const out = { payouts: 0, grossCents: 0, adjustmentCents: 0, netCents: 0, frozen: 0, inFlight: 0, belowMinimum: 0 };
  await sweepPaged(
    (cursor) => prisma.payoutMethod.findMany({ where: { ...where, verified: true, ...afterCursor(cursor) }, select: { id: true, accountId: true }, orderBy: { id: 'asc' }, take: SWEEP_PAGE }),
    async (methods) => {
      const ids = methods.map((m) => m.accountId);
      const [frozen, flying] = await Promise.all([
        prisma.payoutFreeze.findMany({ where: { accountId: { in: ids } }, select: { accountId: true } }),
        prisma.payout.findMany({ where: { creatorId: { in: ids }, status: { in: ['processing', 'held'] } }, select: { creatorId: true } }),
      ]);
      const isFrozen = new Set(frozen.map((f) => f.accountId));
      const isFlying = new Set(flying.map((f) => f.creatorId));
      for (const id of ids) {
        if (isFrozen.has(id)) out.frozen++;
        else if (isFlying.has(id)) out.inFlight++;
        else {
          const { revenueCents, adjustmentCents } = splitShares(await unpaidShares(prisma, id, before));
          const b = payoutBreakdown(revenueCents, adjustmentCents);
          if (revenueCents + adjustmentCents < PAYOUT_MIN_CENTS || b.netCents <= 0) out.belowMinimum++;
          else {
            out.payouts++;
            out.grossCents += b.grossCents;
            out.adjustmentCents += b.adjustmentCents;
            out.netCents += b.netCents;
          }
        }
      }
      return 0;
    },
  );
  return { runDate: nextPayoutDate(now), ...out };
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
    adjustmentCents: p.adjustmentCents,
    netCents: p.netCents,
    status: p.status === 'processing' ? 'upcoming' : p.status === 'held' ? 'held' : p.bankFailedAt ? 'bank_failed' : (p.status as 'paid' | 'failed'),
    requestedAt: p.requestedAt.toISOString(),
    paidAt: p.paidAt?.toISOString() ?? null,
  };
}
