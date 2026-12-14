import type { SupportScope, FundingGoalDto } from '@encre-et-plume/shared';
import { isRecurring } from './entitlement';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * MR-2: what a scope earns each month = the sum of its RECURRING subscriptions' (entitlement.ts isRecurring: active, not cancelled, period running) tier prices. A soft-deleted
 * tier still counts (its subscribers keep paying it). Two queries, however many tiers.
 */
export async function currentMonthlyCents(db: Pick<PrismaService, 'subscription' | 'supportTier'>, scope: SupportScope, scopeId: string): Promise<number> {
  const counts = await db.subscription.groupBy({ by: ['tierId'], where: { scope, scopeId, ...isRecurring() }, _count: { _all: true } });
  if (counts.length === 0) return 0;
  const tiers = await db.supportTier.findMany({ where: { id: { in: counts.map((c) => c.tierId) } }, select: { id: true, priceCents: true } });
  const price = new Map(tiers.map((t) => [t.id, t.priceCents]));
  return counts.reduce((sum, c) => sum + (price.get(c.tierId) ?? 0) * c._count._all, 0);
}

/** progressPct = min(100, current / target × 100). */
export function goalDto(g: { id: string; title: string; description: string; targetCents: number }, currentCents: number): FundingGoalDto {
  const pct = g.targetCents > 0 ? Math.min(100, Math.round((currentCents / g.targetCents) * 100)) : 0;
  return { id: g.id, title: g.title, description: g.description, currentCents, targetCents: g.targetCents, pct };
}
