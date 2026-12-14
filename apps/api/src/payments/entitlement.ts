import type { Prisma } from '@prisma/client';
import type { SupportScope } from '@encre-et-plume/shared';

export type EntitlementDb = Pick<Prisma.TransactionClient, 'subscription'>;

/** The ONE "live subscription" filter: active AND the paid period has not ended. Every counter of paying supporters uses it. */
export const liveSubscription = () => ({ status: 'active', currentPeriodEnd: { gt: new Date() } }) as const;

/**
 * MR-1: the ONE definition of a paying supporter, used by every premium decision (reader/chapter-access):
 * an active subscription on the scope whose paid period has not ended. A missed renewal stops access at
 * `currentPeriodEnd` even before MR-4's lifecycle events flip the status.
 */
export async function isActiveSupporter(db: EntitlementDb, accountId: string, scope: SupportScope, scopeId: string): Promise<boolean> {
  const n = await db.subscription.count({
    where: { supporterId: accountId, scope, scopeId, ...liveSubscription() },
  });
  return n > 0;
}
