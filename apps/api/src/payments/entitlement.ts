import type { Prisma } from '@prisma/client';
import type { SupportScope } from '@encre-et-plume/shared';

export type EntitlementDb = Pick<Prisma.TransactionClient, 'subscription'>;

/**
 * The ONE "live subscription" filter: the paid period has not ended. Every counter of paying supporters
 * and every premium decision uses it. MR-4: whatever the status once paid (active, past_due while the
 * provider retries, cancelled), access runs exactly as far as what was paid: `currentPeriodEnd`.
 */
export const liveSubscription = () => ({ status: { in: ['active', 'past_due', 'cancelled'] }, currentPeriodEnd: { gt: new Date() } });

/**
 * MR-4: the subscriptions that HOLD a supporter's place on a scope (no second checkout beside them): an
 * open checkout, a renewing or failing subscription, and a cancelled one whose paid period still runs
 * (it resumes instead of paying twice).
 */
export const heldSubscription = () => ({
  OR: [{ status: { in: ['pending', 'active', 'past_due'] } }, { status: 'cancelled', currentPeriodEnd: { gt: new Date() } }],
});

/**
 * MR-1: the ONE definition of a paying supporter, used by every premium decision (reader/chapter-access):
 * a live subscription on the scope. A missed renewal stops access at `currentPeriodEnd` even before the
 * provider's events flip the status; a cancel keeps it until then (MR-4).
 */
export async function isActiveSupporter(db: EntitlementDb, accountId: string, scope: SupportScope, scopeId: string): Promise<boolean> {
  const n = await db.subscription.count({
    where: { supporterId: accountId, scope, scopeId, ...liveSubscription() },
  });
  return n > 0;
}

/**
 * MR-4, the fake provider's clock: it never renews, so a renewing (or failing) subscription whose paid
 * period ran out is over. With a real provider this never runs: a lapsed row there may be a renewal in
 * flight, and the provider's own events end subscriptions (`customer.subscription.deleted`).
 */
export async function endLapsedSubscriptions(db: Pick<Prisma.TransactionClient, 'subscription'>, where: Prisma.SubscriptionWhereInput = {}): Promise<number> {
  const now = new Date();
  const { count } = await db.subscription.updateMany({
    where: { ...where, status: { in: ['active', 'past_due'] }, currentPeriodEnd: { lte: now } },
    data: { status: 'cancelled', cancelledAt: now },
  });
  return count;
}
