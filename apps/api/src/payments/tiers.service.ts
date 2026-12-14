import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  MAX_SUPPORT_TIERS,
  type CreateSupportTierRequest,
  type SubscriptionStatus,
  type SupportScope,
  type SupportTiersResponse,
  type UpdateSupportTierRequest,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AgeGateService } from '../age-gate/age-gate.service';
import { BlocksService } from '../blocks/blocks.service';
import { heldSubscription, isRecurring } from './entitlement';
import { assertScopeVisible, resolveSupportScope, type SupportTarget } from './scope';

/** MR-1 « Paliers & récompenses »: public read, scope-owner CRUD. Every write answers the refreshed list. */
@Injectable()
export class TiersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ageGate: AgeGateService,
    private readonly blocks: BlocksService,
  ) {}

  async list(viewerId: string | undefined, scope: SupportScope, scopeId: string, identityDegraded = false): Promise<SupportTiersResponse> {
    const target = await this.target(scope, scopeId);
    await assertScopeVisible({ ageGate: this.ageGate, blocks: this.blocks }, target, scope, scopeId, viewerId, identityDegraded);
    // ponytail: unpaginated — bounded by MAX_SUPPORT_TIERS per scope.
    const tiers = await this.prisma.supportTier.findMany({
      where: { scope, scopeId, deletedAt: null },
      orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
    });
    const counts = tiers.length
      ? await this.prisma.subscription.groupBy({
          by: ['tierId'],
          where: { tierId: { in: tiers.map((t) => t.id) }, ...isRecurring() },
          _count: { _all: true },
        })
      : [];
    const countOf = new Map(counts.map((c) => [c.tierId, c._count._all]));
    const mine = viewerId
      ? await this.prisma.subscription.findMany({
          where: { supporterId: viewerId, scope, scopeId, ...heldSubscription() },
          select: { id: true, tierId: true, status: true, currentPeriodEnd: true },
        })
      : [];
    // MR-4: the one the supporter holds (renewing, failing, or cancelled while it runs) over an open checkout.
    const my = mine.find((s) => s.status !== 'pending') ?? mine[0] ?? null;

    return {
      scope,
      scopeId,
      canEdit: !!viewerId && viewerId === target.ownerId,
      mySubscription: my && {
        id: my.id,
        tierId: my.tierId,
        status: my.status as SubscriptionStatus,
        access: my.status !== 'pending' && !!my.currentPeriodEnd && my.currentPeriodEnd > new Date(),
      },
      acceptsDonations: target.ownerId !== null,
      tiers: tiers.map((t) => ({
        id: t.id,
        name: t.name,
        priceCents: t.priceCents,
        perks: t.perks,
        popular: t.popular,
        order: t.order,
        subscriberCount: countOf.get(t.id) ?? 0,
      })),
    };
  }

  async create(accountId: string, dto: CreateSupportTierRequest): Promise<SupportTiersResponse> {
    const { scope, scopeId } = dto;
    this.assertOwner(await this.target(scope, scopeId), accountId);
    const name = cleanName(dto.name);
    const count = await this.prisma.supportTier.count({ where: { scope, scopeId, deletedAt: null } });
    if (count >= MAX_SUPPORT_TIERS) throw new BadRequestException(`Vous proposez déjà ${MAX_SUPPORT_TIERS} paliers, le maximum.`);

    await this.prisma.$transaction(async (tx) => {
      if (dto.popular) await tx.supportTier.updateMany({ where: { scope, scopeId, deletedAt: null, popular: true }, data: { popular: false } });
      await tx.supportTier.create({
        data: { scope, scopeId, name, priceCents: dto.priceCents, perks: cleanPerks(dto.perks), popular: dto.popular, order: count },
      });
    });
    return this.list(accountId, scope, scopeId);
  }

  async update(accountId: string, id: string, dto: UpdateSupportTierRequest): Promise<SupportTiersResponse> {
    const tier = await this.liveTier(id);
    const scope = tier.scope as SupportScope;
    this.assertOwner(await this.target(scope, tier.scopeId), accountId);

    const data: { name?: string; priceCents?: number; perks?: string[]; popular?: boolean } = {};
    if (dto.name !== undefined) data.name = cleanName(dto.name);
    if (dto.priceCents !== undefined) data.priceCents = dto.priceCents;
    if (dto.perks !== undefined) data.perks = cleanPerks(dto.perks);
    if (dto.popular !== undefined) data.popular = dto.popular;

    await this.prisma.$transaction(async (tx) => {
      if (dto.popular) {
        await tx.supportTier.updateMany({ where: { scope, scopeId: tier.scopeId, deletedAt: null, popular: true }, data: { popular: false } });
      }
      if (Object.keys(data).length > 0) await tx.supportTier.update({ where: { id }, data });
      if (dto.order !== undefined) {
        // Move to index `order` and renumber the scope 0..n-1 in one go (no gaps, no ties).
        const ids = (
          await tx.supportTier.findMany({
            where: { scope, scopeId: tier.scopeId, deletedAt: null },
            orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
            select: { id: true },
          })
        )
          .map((t) => t.id)
          .filter((x) => x !== id);
        ids.splice(Math.max(0, Math.min(dto.order, ids.length)), 0, id);
        for (const [order, tierId] of ids.entries()) await tx.supportTier.update({ where: { id: tierId }, data: { order } });
      }
    });
    return this.list(accountId, scope, tier.scopeId);
  }

  /**
   * Soft delete: the tier stops being offered, but subscriptions (and the earnings behind them) keep
   * pointing at what they paid for. Current subscribers keep their subscription until MR-4 changes it.
   */
  async remove(accountId: string, id: string): Promise<SupportTiersResponse> {
    const tier = await this.liveTier(id);
    const scope = tier.scope as SupportScope;
    this.assertOwner(await this.target(scope, tier.scopeId), accountId);
    await this.prisma.supportTier.update({ where: { id }, data: { deletedAt: new Date(), popular: false } });
    return this.list(accountId, scope, tier.scopeId);
  }

  private async target(scope: SupportScope, scopeId: string): Promise<SupportTarget> {
    const target = await resolveSupportScope(this.prisma, scope, scopeId);
    if (!target) throw new NotFoundException('Soutien introuvable');
    return target;
  }

  private async liveTier(id: string) {
    const tier = await this.prisma.supportTier.findFirst({ where: { id, deletedAt: null } });
    if (!tier) throw new NotFoundException('Palier introuvable');
    return tier;
  }

  private assertOwner(target: SupportTarget, accountId: string): void {
    if (target.ownerId !== accountId) throw new ForbiddenException('Seule la personne propriétaire peut gérer les paliers.');
  }
}

function cleanName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new BadRequestException('Le palier doit avoir un nom.');
  return trimmed;
}

const cleanPerks = (perks: string[]) => perks.map((p) => p.trim()).filter(Boolean);
