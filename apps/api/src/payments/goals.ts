import { Logger } from '@nestjs/common';
import type { SupportScope, FundingGoalDto } from '@encre-et-plume/shared';
import { isRecurring } from './entitlement';
import type { PrismaService } from '../prisma/prisma.service';
import type { QueueService } from '../queue/queue.service';

const logger = new Logger('FundingGoals');

/** MR-2: the fan-out job that tells the owner and the supporters a goal was reached (NotificationsFanoutProcessor). */
export const GOAL_REACHED_JOB = 'goal-reached';
export interface GoalReachedJob {
  goalId: string;
  /** The claim it announces: a goal re-armed since (new target) or deleted is skipped. */
  reachedAt: string;
}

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

/**
 * MR-2: announces, ONCE, each goal of the scope that the current monthly amount now reaches. The guarded claim
 * (`reachedAt` null → now) is the idempotency key: a redelivered or concurrent event loses it and says nothing. A
 * queue outage releases the claim, so the next event announces it instead of losing it. Runs after the money commit.
 */
export async function announceReachedGoals(
  db: Pick<PrismaService, 'fundingGoal' | 'subscription' | 'supportTier'>,
  queue: Pick<QueueService, 'enqueue'>,
  scope: SupportScope,
  scopeId: string,
): Promise<number> {
  const open = await db.fundingGoal.findMany({ where: { ...(scope === 'project' ? { workId: scopeId } : { accountId: scopeId }), reachedAt: null }, select: { id: true, targetCents: true } });
  if (!open.length) return 0;
  const current = await currentMonthlyCents(db, scope, scopeId);
  let announced = 0;
  for (const g of open) {
    if (g.targetCents > current) continue;
    const at = new Date();
    if (!(await db.fundingGoal.updateMany({ where: { id: g.id, reachedAt: null }, data: { reachedAt: at } })).count) continue;
    try {
      await queue.enqueue<GoalReachedJob>('notifications-fanout', GOAL_REACHED_JOB, { goalId: g.id, reachedAt: at.toISOString() }, { idempotencyKey: `goal-reached-${g.id}-${at.getTime()}` });
      announced++;
    } catch {
      await db.fundingGoal.updateMany({ where: { id: g.id, reachedAt: at }, data: { reachedAt: null } });
      logger.warn(`goal-reached enqueue failed for goal ${g.id}: claim released, the next event retries`); // ids only
    }
  }
  return announced;
}
