import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  MAX_FUNDING_GOALS,
  type CreateFundingGoalRequest,
  type FundingGoalsResponse,
  type SupportScope,
  type UpdateFundingGoalRequest,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { AgeGateService } from '../age-gate/age-gate.service';
import { BlocksService } from '../blocks/blocks.service';
import { assertScopeVisible, resolveSupportScope, type SupportTarget } from './scope';
import { currentMonthlyCents, goalDto } from './goals';

/** MR-2 « Objectifs de financement »: public read, scope-owner CRUD. Every write answers the refreshed list. */
@Injectable()
export class GoalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ageGate: AgeGateService,
    private readonly blocks: BlocksService,
    private readonly redis: RedisService,
  ) {}

  async list(viewerId: string | undefined, scope: SupportScope, scopeId: string, identityDegraded = false): Promise<FundingGoalsResponse> {
    const target = await this.target(scope, scopeId);
    await assertScopeVisible({ ageGate: this.ageGate, blocks: this.blocks }, target, scope, scopeId, viewerId, identityDegraded);
    // ponytail: unpaginated, bounded by MAX_FUNDING_GOALS per scope.
    const rows = await this.prisma.fundingGoal.findMany({ where: where(scope, scopeId), orderBy: [{ order: 'asc' }, { id: 'asc' }] });
    const current = rows.length ? await currentMonthlyCents(this.prisma, scope, scopeId) : 0;
    return { scope, scopeId, canEdit: !!viewerId && viewerId === target.ownerId, goals: rows.map((g) => goalDto(g, current)) };
  }

  async create(accountId: string, dto: CreateFundingGoalRequest): Promise<FundingGoalsResponse> {
    const { scope, scopeId } = dto;
    const target = await this.target(scope, scopeId);
    this.assertOwner(target, accountId);
    const title = cleanTitle(dto.title);
    // Count, cap and insert under a row lock on the scope's owner row (transaction-scoped, PgBouncer-safe):
    // two concurrent creates cannot both pass the cap or take the same order.
    await this.prisma.$transaction(async (tx) => {
      if (scope === 'project') await tx.$queryRaw`SELECT id FROM "Work" WHERE id = ${scopeId}::uuid FOR UPDATE`;
      else await tx.$queryRaw`SELECT id FROM "Account" WHERE id = ${scopeId}::uuid FOR UPDATE`;
      const count = await tx.fundingGoal.count({ where: where(scope, scopeId) });
      if (count >= MAX_FUNDING_GOALS) throw new BadRequestException(`Vous avez déjà ${MAX_FUNDING_GOALS} objectifs, le maximum.`);
      await tx.fundingGoal.create({
        data: { ...(scope === 'project' ? { workId: scopeId } : { accountId: scopeId }), title, description: dto.description.trim(), targetCents: dto.targetCents, order: count },
      });
    });
    await this.dropWorkCache(target);
    return this.list(accountId, scope, scopeId);
  }

  async update(accountId: string, id: string, dto: UpdateFundingGoalRequest): Promise<FundingGoalsResponse> {
    const { goal, scope, scopeId, target } = await this.owned(accountId, id);
    const data: { title?: string; description?: string; targetCents?: number; reachedAt?: null } = {};
    if (dto.title !== undefined) data.title = cleanTitle(dto.title);
    if (dto.description !== undefined) data.description = dto.description.trim();
    // A new target is a new milestone: re-armed, it is announced again once reached (MR-2 announceReachedGoals).
    if (dto.targetCents !== undefined && dto.targetCents !== goal.targetCents) Object.assign(data, { targetCents: dto.targetCents, reachedAt: null });

    await this.prisma.$transaction(async (tx) => {
      if (Object.keys(data).length > 0) await tx.fundingGoal.update({ where: { id: goal.id }, data });
      if (dto.order !== undefined) {
        // Move to index `order` and renumber the scope 0..n-1 (no gaps, no ties), as the tiers do.
        const ids = (await tx.fundingGoal.findMany({ where: where(scope, scopeId), orderBy: [{ order: 'asc' }, { id: 'asc' }], select: { id: true } }))
          .map((g) => g.id)
          .filter((x) => x !== id);
        ids.splice(Math.max(0, Math.min(dto.order, ids.length)), 0, id);
        for (const [order, goalId] of ids.entries()) await tx.fundingGoal.update({ where: { id: goalId }, data: { order } });
      }
    });
    await this.dropWorkCache(target);
    return this.list(accountId, scope, scopeId);
  }

  /** A goal carries no money, so it is really deleted (« ✕ »). */
  async remove(accountId: string, id: string): Promise<FundingGoalsResponse> {
    const { goal, scope, scopeId, target } = await this.owned(accountId, id);
    await this.prisma.fundingGoal.delete({ where: { id: goal.id } });
    await this.dropWorkCache(target);
    return this.list(accountId, scope, scopeId);
  }

  /** The work page (cached 60 s, WorksService) shows the goals: drop it so the aside card is not stale. */
  private async dropWorkCache(target: SupportTarget): Promise<void> {
    if (target.workSlug) await this.redis.del(`work:${target.workSlug}`).catch(() => {});
  }

  private async owned(accountId: string, id: string) {
    const goal = await this.prisma.fundingGoal.findFirst({ where: { id } });
    if (!goal) throw new NotFoundException('Objectif introuvable');
    const scope: SupportScope = goal.workId ? 'project' : 'profile';
    const scopeId = (goal.workId ?? goal.accountId) as string;
    // A goal on an unpublished work or an erased account answers the same 404 as an unknown one.
    const target = await this.target(scope, scopeId, 'Objectif introuvable');
    this.assertOwner(target, accountId);
    return { goal, scope, scopeId, target };
  }

  private async target(scope: SupportScope, scopeId: string, message = 'Soutien introuvable'): Promise<SupportTarget> {
    const target = await resolveSupportScope(this.prisma, scope, scopeId);
    if (!target) throw new NotFoundException(message);
    return target;
  }

  private assertOwner(target: SupportTarget, accountId: string): void {
    if (target.ownerId !== accountId) throw new ForbiddenException('Seule la personne propriétaire peut gérer les objectifs.');
  }
}

const where = (scope: SupportScope, scopeId: string) => (scope === 'project' ? { workId: scopeId } : { accountId: scopeId });

function cleanTitle(title: string): string {
  const trimmed = title.trim();
  if (!trimmed) throw new BadRequestException("L'objectif doit avoir un titre.");
  return trimmed;
}
