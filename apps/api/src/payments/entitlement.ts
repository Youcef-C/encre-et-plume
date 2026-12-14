import type { Prisma } from '@prisma/client';
import type { SupportScope } from '@encre-et-plume/shared';

export type EntitlementDb = Pick<Prisma.TransactionClient, 'subscription'>;

/** The statuses a subscription can hold once it has been paid. */
const PAID = ['active', 'past_due', 'cancelled'];

/**
 * A RENEWING (active) subscription keeps its access this long past `currentPeriodEnd`: the provider
 * finalises and charges the renewal invoice about an hour after the period ends (Stripe), and premium
 * chapters must not lock every month in that gap. A failed renewal (past_due) or a cancel gets no grace.
 */
export const RENEWAL_GRACE_MS = 2 * 3600 * 1000;

/**
 * MR-4, the two predicates of « a subscriber » (controller ruling), one module:
 * - hasAccess: what was paid still runs, whatever the status since (a cancel keeps chapters and perks to
 *   the period end; a failed renewal loses them once the paid period is over), plus the renewal grace for
 *   an active one. Chapter access and perks.
 * - isRecurring: it renews (active, not cancelled), its period running (renewal grace included). Goal
 *   progress (MR-2), the public tier counts and the roster's « personnes abonnées » headline.
 */
export const hasAccess = () => ({
  OR: [
    { status: { in: PAID }, currentPeriodEnd: { gt: new Date() } },
    { status: 'active', currentPeriodEnd: { gt: new Date(Date.now() - RENEWAL_GRACE_MS) } },
  ],
});
export const isRecurring = () => ({ status: 'active', currentPeriodEnd: { gt: new Date(Date.now() - RENEWAL_GRACE_MS) } });

/** hasAccess for one row already read (the same rule, in code). */
export function rowHasAccess(s: { status: string; currentPeriodEnd: Date | null }, now = Date.now()): boolean {
  if (!s.currentPeriodEnd || !PAID.includes(s.status)) return false;
  return s.currentPeriodEnd.getTime() > now - (s.status === 'active' ? RENEWAL_GRACE_MS : 0);
}

/**
 * MR-4: the subscriptions that HOLD a supporter's place on a scope (no second checkout beside them): an
 * open checkout, a renewing or failing subscription, and a cancelled one whose paid period still runs
 * (it resumes instead of paying twice).
 */
export const heldSubscription = () => ({
  OR: [{ status: { in: ['pending', 'active', 'past_due'] } }, { status: 'cancelled', currentPeriodEnd: { gt: new Date() } }],
});

/**
 * MR-1: the ONE definition of a paying supporter for premium decisions (reader/chapter-access): access on
 * the scope (hasAccess). A missed renewal stops access at `currentPeriodEnd` even before the provider's
 * events flip the status; a cancel keeps it until then (MR-4).
 */
export async function isActiveSupporter(db: EntitlementDb, accountId: string, scope: SupportScope, scopeId: string): Promise<boolean> {
  const n = await db.subscription.count({
    where: { supporterId: accountId, scope, scopeId, ...hasAccess() },
  });
  return n > 0;
}
