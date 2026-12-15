import { Prisma, type PrismaClient } from '@prisma/client';
import { ERASED_BALANCE_FORFEIT, ERASED_BALANCE_HOLD_MONTHS } from '@encre-et-plume/shared';
import { SWEEP_PAGE, sweepPaged } from '../maintenance/sweep';
import { recordFinanceAudit } from './finance-audit';
import { lockPayee, unpaidShares } from './payouts';

/** The daily `payouts` job that moves the old unpaid balances of erased accounts to the platform. */
export const ERASED_BALANCE_FORFEIT_JOB = 'erased-balance-forfeit';

/** Erased before this instant: the hold is over. */
export function erasedBalanceCutoff(now = new Date()): Date {
  const d = new Date(now);
  d.setUTCMonth(d.getUTCMonth() - ERASED_BALANCE_HOLD_MONTHS);
  return d;
}

/**
 * MR-6 × F-14 (owner, 2026-12-15): money owed to an erased account that cannot be paid out (under the minimum, or no payout
 * account left: the erasure deleted it) stays owed for ERASED_BALANCE_HOLD_MONTHS after the erasure, then goes to the
 * platform's own account. Bounded and paged (sweepPaged over the tombstones that ever earned), one short transaction per
 * account. Rulings: the clock starts at the erasure (Account.deletedAt); only a positive balance moves (a debt stays as
 * it is); a tombstone whose payouts an admin froze keeps its money (the freeze is the staff's hold, AD-12).
 * `accounts` narrows it (tests on the shared database). Returns how many balances it moved.
 * ponytail: every old earner tombstone is re-read each run (a moved one reads 0); past SWEEP_RUN_CAP of them, a
 * forfeited-through watermark per account.
 */
export function forfeitErasedBalances(prisma: Pick<PrismaClient, '$queryRaw' | '$transaction'>, now = new Date(), accounts?: string[]): Promise<number> {
  const cutoff = erasedBalanceCutoff(now);
  const only = accounts ? Prisma.sql`AND a.id = ANY(${accounts}::uuid[])` : Prisma.empty;
  return sweepPaged(
    (cursor) => prisma.$queryRaw<{ id: string }[]>`
      SELECT a.id FROM "Account" a
      WHERE a."deletedAt" < ${cutoff} ${cursor ? Prisma.sql`AND a.id > ${cursor}::uuid` : Prisma.empty} ${only}
        AND NOT EXISTS (SELECT 1 FROM "PayoutFreeze" f WHERE f."accountId" = a.id)
        AND (EXISTS (SELECT 1 FROM "WorkCreator" w WHERE w."accountId" = a.id)
          OR EXISTS (SELECT 1 FROM "Earning" e WHERE e.scope = 'profile' AND e."scopeId" = a.id)
          OR EXISTS (SELECT 1 FROM "BalanceAdjustment" b WHERE b."creatorId" = a.id))
      ORDER BY a.id
      LIMIT ${SWEEP_PAGE}`,
    async (rows) => {
      let moved = 0;
      for (const r of rows) if (await forfeitOne(prisma, r.id)) moved++;
      return moved;
    },
  );
}

/**
 * One tombstone, in one transaction under its payee lock (the lock every payout and freeze takes): its whole unpaid
 * balance (unpaidShares, the split version recorded on each earning) becomes an append-only pair, an adjustment that
 * zeroes it and the platform's FinanceAudit entry (the amount it receives) under the key `<reason>:<account>:<n>` (n =
 * its moves so far: a racing run fails on the key and rolls the whole pair back), plus its action-log row (no actor: the
 * platform's act). Earnings, split versions and payouts are never touched.
 */
async function forfeitOne(prisma: Pick<PrismaClient, '$transaction'>, accountId: string): Promise<boolean> {
  try {
    return await prisma.$transaction(async (tx) => {
      await lockPayee(tx, accountId);
      if (await tx.payoutFreeze.findUnique({ where: { accountId }, select: { accountId: true } })) return false; // frozen since the page was read
      const cents = (await unpaidShares(tx, accountId)).reduce((s, x) => s + x.cents, 0);
      if (cents <= 0) return false;
      const n = await tx.balanceAdjustment.count({ where: { creatorId: accountId, reason: ERASED_BALANCE_FORFEIT } });
      await tx.balanceAdjustment.create({ data: { creatorId: accountId, amountCents: -cents, reason: ERASED_BALANCE_FORFEIT, adminId: null } });
      const reason = ERASED_BALANCE_FORFEIT;
      await recordFinanceAudit(tx, { actorId: null, action: reason, targetType: 'account', targetId: accountId, amountCents: cents, reason, idempotencyKey: `${reason}:${accountId}:${n}` });
      // The AD-10 trigger logs a FinanceAudit row only with an actor: the platform's act is logged here, without one.
      await tx.userActionLog.create({ data: { actorId: null, action: 'balance_adjusted', targetType: 'account', targetId: accountId, metadata: { amountCents: -cents, reason } } });
      return true;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return false; // another run moved it
    throw e;
  }
}
