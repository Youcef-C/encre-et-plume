import { ForbiddenException, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  NEW_SUBSCRIBER_DAYS,
  SUBSCRIBER_FILTERS,
  type SubscriberFilter,
  type SubscriberMetrics,
  type SubscriberRow,
  type SubscribersResponse,
  type SupportScope,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { BlocksService } from '../blocks/blocks.service';
import { hasAccess, isRecurring } from './entitlement';

const DAY_MS = 24 * 3600 * 1000;
// ponytail: offset paging (the sort is on the tier's price, a relation); keyset on (price, id) if a
// roster ever grows past a few thousand rows.
const PAGE = 30;

interface TierLite {
  id: string;
  name: string;
  priceCents: number;
  deletedAt: Date | null;
}

interface RosterRow {
  id: string;
  supporterId: string;
  tierId: string;
  status: string;
  startedAt: Date | null;
  tier: { id: string; name: string; priceCents: number };
  supporter: { id: string; displayName: string; profileSlug: string; avatar: string | null; deletedAt: Date | null };
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();

/**
 * « Mécènes » = the tier named Mécène and every tier priced at or above it; a scope without one: its
 * highest tier. A soft-deleted tier still counts by its price (its subscribers keep paying it).
 */
export function patronTierIds(tiers: TierLite[]): string[] {
  const live = tiers.filter((t) => !t.deletedAt);
  const floor = live.find((t) => fold(t.name) === 'mecene')?.priceCents ?? (live.length ? Math.max(...live.map((t) => t.priceCents)) : Infinity);
  return tiers.filter((t) => t.priceCents >= floor).map((t) => t.id);
}

const pct = (x: number) => Math.round(x * 1000) / 10;

/**
 * MR-4 « Abonnements du projet »: the scope owner's roster, its segments and its retention. The population
 * is every subscription whose paid period still runs plus the failing ones the provider is retrying
 * (« À risque »), so a supporter about to be lost is visible before they are. The headline counts both
 * predicates (entitlement.ts): the subscriptions that renew, and those whose access still runs.
 */
@Injectable()
export class SubscribersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly blocks: BlocksService,
  ) {}

  async roster(
    viewerId: string,
    q: { scope: SupportScope; id: string; filter?: SubscriberFilter; cursor?: string },
  ): Promise<SubscribersResponse> {
    await this.assertOwner(viewerId, q.scope, q.id);
    const tiers = await this.tiers(q.scope, q.id);
    const where = segments(q.scope, q.id, patronTierIds(tiers));
    const offset = Number(q.cursor ?? 0);

    const [counts, recurring, withAccess, rows, hidden] = await Promise.all([
      Promise.all(SUBSCRIBER_FILTERS.map((f) => this.prisma.subscription.count({ where: where[f] }))),
      this.prisma.subscription.count({ where: { scope: q.scope, scopeId: q.id, ...isRecurring() } }),
      this.prisma.subscription.count({ where: { scope: q.scope, scopeId: q.id, ...hasAccess() } }),
      this.prisma.subscription.findMany({
        where: where[q.filter ?? 'all'],
        orderBy: [{ tier: { priceCents: 'desc' } }, { startedAt: 'asc' }, { id: 'asc' }],
        take: PAGE,
        skip: offset,
        include: {
          tier: { select: { id: true, name: true, priceCents: true } },
          supporter: { select: { id: true, displayName: true, profileSlug: true, avatar: true, deletedAt: true } },
        },
      }) as unknown as Promise<RosterRow[]>,
      this.blocks.hiddenAuthorIds(viewerId),
    ]);

    const patrons = new Set(patronTierIds(tiers));
    const newSince = Date.now() - NEW_SUBSCRIBER_DAYS * DAY_MS;
    return {
      counts: Object.fromEntries(SUBSCRIBER_FILTERS.map((f, i) => [f, counts[i]])) as SubscribersResponse['counts'],
      totals: { recurring, withAccess },
      items: rows.map((r): SubscriberRow => {
        const shown = !r.supporter.deletedAt && !hidden.has(r.supporterId);
        const since = r.startedAt ?? new Date(0);
        return {
          id: r.id,
          supporter: shown ? { id: r.supporter.id, displayName: r.supporter.displayName, slug: r.supporter.profileSlug, avatar: r.supporter.avatar } : null,
          tierName: r.tier.name,
          patron: patrons.has(r.tierId),
          since: since.toISOString(),
          monthlyCents: r.tier.priceCents,
          isNew: since.getTime() >= newSince,
          // The flag only: why (a refused card, a cancel) stays the supporter's (data minimisation).
          atRisk: r.status === 'past_due' || r.status === 'cancelled',
        };
      }),
      nextCursor: rows.length === PAGE ? String(offset + PAGE) : null,
    };
  }

  /**
   * The per-tier distribution (the roster's population), and churn over the last NEW_SUBSCRIBER_DAYS: of
   * the subscriptions running at the start of the window, the share whose access has ended since.
   * ponytail: a supporter who left and came back inside the window counts as churned once.
   */
  async metrics(viewerId: string, scope: SupportScope, scopeId: string): Promise<SubscriberMetrics> {
    await this.assertOwner(viewerId, scope, scopeId);
    return this.tierMetrics(scope, scopeId);
  }

  /** The metrics alone: the caller checked who may read them (the owner here, a current member for MR-5). */
  async tierMetrics(scope: SupportScope, scopeId: string): Promise<SubscriberMetrics> {
    const now = new Date();
    const start = new Date(now.getTime() - NEW_SUBSCRIBER_DAYS * DAY_MS);
    const ranAtStart = { scope, scopeId, status: { not: 'pending' }, startedAt: { lte: start }, currentPeriodEnd: { gt: start } };
    const [groups, tiers, base, churned] = await Promise.all([
      this.prisma.subscription.groupBy({ by: ['tierId'], where: segments(scope, scopeId, []).all, _count: { _all: true } }),
      this.tiers(scope, scopeId),
      this.prisma.subscription.count({ where: ranAtStart }),
      this.prisma.subscription.count({ where: { ...ranAtStart, currentPeriodEnd: { gt: start, lte: now } } }),
    ]);
    const count = new Map(groups.map((g) => [g.tierId, g._count._all]));
    const shown = tiers.filter((t) => !t.deletedAt || count.get(t.id));
    const churnRate = base ? pct(churned / base) : null;
    return {
      total: groups.reduce((sum, g) => sum + g._count._all, 0),
      tiers: shown.map((t) => ({ id: t.id, name: t.name, priceCents: t.priceCents, count: count.get(t.id) ?? 0 })),
      retentionRate: churnRate === null ? null : Math.round((100 - churnRate) * 10) / 10,
      churnRate,
      periodDays: NEW_SUBSCRIBER_DAYS,
    };
  }

  /** Every tier of the scope, soft-deleted ones included (bounded by MAX_SUPPORT_TIERS plus retired ones). */
  private tiers(scope: SupportScope, scopeId: string): Promise<TierLite[]> {
    return this.prisma.supportTier.findMany({
      where: { scope, scopeId },
      select: { id: true, name: true, priceCents: true, deletedAt: true },
      orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
    });
  }

  /** The roster is the scope owner's alone (MR-1 owner: the project's owner, a profile's account). */
  private async assertOwner(viewerId: string, scope: SupportScope, scopeId: string): Promise<void> {
    const ownerId =
      scope === 'profile'
        ? scopeId
        : (await this.prisma.work.findUnique({ where: { id: scopeId }, select: { project: { select: { ownerId: true } } } }))?.project?.ownerId;
    if (!ownerId || ownerId !== viewerId) throw new ForbiddenException('Seule la personne propriétaire voit ses abonnements.');
  }
}

/** The four segments' filters. */
function segments(scope: SupportScope, scopeId: string, patronIds: string[]): Record<SubscriberFilter, Prisma.SubscriptionWhereInput> {
  // Everyone with access, plus the failing ones the provider still retries (« À risque » before they leave).
  const all = { scope, scopeId, OR: [hasAccess(), { status: 'past_due' }] };
  return {
    all,
    new: { ...all, startedAt: { gte: new Date(Date.now() - NEW_SUBSCRIBER_DAYS * DAY_MS) } },
    patrons: { ...all, tierId: { in: patronIds } },
    at_risk: { scope, scopeId, OR: [{ status: 'past_due' }, { status: 'cancelled', currentPeriodEnd: { gt: new Date() } }] },
  };
}
