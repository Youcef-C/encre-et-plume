import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  CreateSubscriptionRequest,
  CreateSubscriptionResponse,
  MySubscriptionItem,
  MySubscriptionsResponse,
  SubscriptionDto,
  SupportScope,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AgeGateService } from '../age-gate/age-gate.service';
import { BlocksService } from '../blocks/blocks.service';
import { PAYMENT_PROVIDER, webOrigin, type PaymentProvider } from './payment-provider';
import { PaymentEventsService } from './payment-events.service';
import { assertScopeVisible, resolveSupportScope } from './scope';
import { endLapsedSubscriptions, heldSubscription } from './entitlement';

const MONTH_S = 30 * 24 * 3600;
const PAGE = 20;
const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === 'P2002';

const TIER = { select: { id: true, name: true, priceCents: true } } as const;
const UNREACHABLE = 'Le prestataire de paiement ne répond pas. Réessayez dans un instant.';

/** Why POST /subscriptions refuses a second subscription beside the one the supporter holds. */
const HELD: Record<string, string> = {
  active: 'Vous soutenez déjà avec un abonnement actif.',
  past_due: 'Le dernier paiement de votre abonnement a échoué : retrouvez-le dans « Mes abonnements ».',
  cancelled: 'Votre abonnement annulé court encore : reprenez-le dans « Mes abonnements ».',
};

interface OwnedRow {
  id: string;
  scope: string;
  scopeId: string;
  tierId: string;
  status: string;
  providerRef: string | null;
  startedAt: Date | null;
  currentPeriodEnd: Date | null;
  cancelledAt: Date | null;
  tier: { id: string; name: string; priceCents: number };
}

/**
 * MR-1 subscribe: a pending row, then the provider's hosted checkout. Activation is the worker's job.
 * MR-4 « Mes abonnements »: the supporter's own list, tier change, cancel and resume. Each goes through
 * the provider first; once it confirmed, the row is written here (so the page reflects it at once). The
 * provider's lifecycle events (renewal, failure, end) are the worker's (ledger.ts).
 */
@Injectable()
export class SubscriptionsService {
  private readonly logger = new Logger(SubscriptionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly events: PaymentEventsService,
    private readonly ageGate: AgeGateService,
    private readonly blocks: BlocksService,
  ) {}

  async create(accountId: string, dto: CreateSubscriptionRequest, identityDegraded = false): Promise<CreateSubscriptionResponse> {
    const { scope, scopeId, tierId } = dto;
    const tier = await this.prisma.supportTier.findFirst({ where: { id: tierId, scope, scopeId, deletedAt: null } });
    if (!tier) throw new BadRequestException('Ce palier ne fait pas partie de ce soutien.');
    const target = await resolveSupportScope(this.prisma, scope, scopeId);
    if (!target) throw new NotFoundException('Soutien introuvable');
    await assertScopeVisible({ ageGate: this.ageGate, blocks: this.blocks }, target, scope, scopeId, accountId, identityDegraded);
    if (target.ownerId === accountId) throw new ForbiddenException('Vous ne pouvez pas vous soutenir vous-même.');

    const sub = await this.pendingRow(accountId, scope, scopeId, tierId);
    // A reused row's previous checkout is closed BEFORE a new one opens: never two payable pages for one
    // row. Already paid → 409 (the payment is on its way), no new page.
    if (sub.checkoutRef) await this.provider.expireCheckout(sub.checkoutRef).catch((e) => this.providerError(e, sub.id));

    const page = `${webOrigin()}${target.path}`;
    const checkout = await this.provider
      .createSubscriptionCheckout({
        subscriptionId: sub.id,
        tierId,
        amountCents: tier.priceCents,
        label: `${tier.name} (${target.title})`,
        successUrl: `${page}?paiement=ok`,
        cancelUrl: `${page}?paiement=annule`,
      })
      .catch((e) => this.providerError(e, sub.id));

    // Compare-and-swap on the open session: of two concurrent POSTs on one row, the second backs off and
    // closes the page it just opened.
    const swapped = await this.prisma.subscription.updateMany({
      where: { id: sub.id, status: 'pending', checkoutRef: sub.checkoutRef },
      data: { checkoutRef: checkout.sessionId, tierId },
    });
    if (swapped.count === 0) {
      await this.provider.expireCheckout(checkout.sessionId).catch(() => undefined);
      throw new ConflictException("Une autre page de paiement vient d'être ouverte pour ce soutien.");
    }
    return { subscription: toDto({ ...sub, tierId }), checkoutUrl: checkout.url };
  }

  /**
   * The supporter's one pending row on this scope (an abandoned checkout is reused, never piled up), or
   * a new one. The partial unique index makes the second of two concurrent creates fail: it then reuses
   * the row the first one wrote.
   */
  private async pendingRow(accountId: string, scope: SupportScope, scopeId: string, tierId: string) {
    // MR-4 carry: the fake never renews, so its lapsed subscription is over, not a 409 (nor, once the new
    // one activates, a clash on the one-active index).
    if (this.provider.simulated) await endLapsedSubscriptions(this.prisma, { supporterId: accountId, scope, scopeId });
    for (let attempt = 0; ; attempt++) {
      const mine = await this.prisma.subscription.findMany({ where: { supporterId: accountId, scope, scopeId, ...heldSubscription() } });
      // One subscription per scope (also a partial unique index on active): a tier change, a resume or
      // « Mes abonnements », never a second one paying beside it.
      const held = mine.find((s) => s.status !== 'pending');
      if (held) throw new ConflictException(HELD[held.status]);
      if (mine[0]) return mine[0];
      try {
        return await this.prisma.subscription.create({ data: { supporterId: accountId, scope, scopeId, tierId } });
      } catch (e) {
        if (!isUniqueViolation(e) || attempt > 0) throw e;
      }
    }
  }

  /** GET /me/subscriptions — current and past (never an open checkout), newest first. */
  async listMine(accountId: string, cursor?: string): Promise<MySubscriptionsResponse> {
    if (this.provider.simulated) await endLapsedSubscriptions(this.prisma, { supporterId: accountId });
    const rows = (await this.prisma.subscription.findMany({
      where: { supporterId: accountId, status: { not: 'pending' } },
      orderBy: { id: 'desc' },
      take: PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      include: { tier: TIER },
    })) as OwnedRow[];
    return { items: await this.items(rows), nextCursor: rows.length === PAGE ? rows[rows.length - 1].id : null };
  }

  /**
   * PATCH /subscriptions/:id — only a running, renewing subscription, to a live tier of the same scope.
   * Upgrade: the provider charges the difference for the rest of the paid period now (the fake sends that
   * charge through the webhook path, it becomes an Earning when applied, like any charge). Downgrade: at
   * once and unprorated, the paid period is neither refunded nor credited (refunds are MR-7).
   */
  async changeTier(accountId: string, id: string, tierId: string, identityDegraded = false): Promise<MySubscriptionItem> {
    const sub = await this.owned(accountId, id);
    if (sub.status !== 'active' || !sub.currentPeriodEnd || sub.currentPeriodEnd <= new Date()) {
      throw new ConflictException('Seul un abonnement en cours peut changer de palier.');
    }
    if (sub.tierId === tierId) return (await this.items([sub]))[0];
    const tier = await this.prisma.supportTier.findFirst({ where: { id: tierId, scope: sub.scope, scopeId: sub.scopeId, deletedAt: null } });
    if (!tier) throw new BadRequestException('Ce palier ne fait pas partie de ce soutien.');
    const scope = sub.scope as SupportScope;
    const target = await resolveSupportScope(this.prisma, scope, sub.scopeId);
    if (!target) throw new NotFoundException('Soutien introuvable');
    await assertScopeVisible({ ageGate: this.ageGate, blocks: this.blocks }, target, scope, sub.scopeId, accountId, identityDegraded);

    const upgrade = tier.priceCents > sub.tier.priceCents;
    if (sub.providerRef) {
      await this.provider
        .changeSubscriptionTier({
          providerRef: sub.providerRef,
          subscriptionId: sub.id,
          tierId,
          amountCents: tier.priceCents,
          label: `${tier.name} (${target.title})`,
          prorate: upgrade,
        })
        .catch((e) => this.providerError(e, sub.id, UNREACHABLE));
    }
    // The charge is sent before the row moves: if writing the row fails, the applied invoice still moves
    // the tier (its metadata names it).
    if (upgrade && this.provider.simulated) await this.simulateProration(sub, tier);
    const moved = await this.prisma.subscription.updateMany({ where: { id, status: 'active', tierId: sub.tierId }, data: { tierId } });
    if (moved.count === 0) throw new ConflictException('Cet abonnement vient de changer. Rechargez la page.');
    return (await this.items([await this.owned(accountId, id)]))[0];
  }

  /**
   * POST /subscriptions/:id/cancel — the future only: a running subscription stops renewing and keeps its
   * access until the end of the paid period; a failing one ends now (nothing paid is left to run, and the
   * provider stops retrying the card). Earnings already recorded are untouched, nothing is refunded.
   */
  async cancel(accountId: string, id: string): Promise<MySubscriptionItem> {
    const sub = await this.owned(accountId, id);
    if (sub.status === 'cancelled') return (await this.items([sub]))[0];
    if (sub.status !== 'active' && sub.status !== 'past_due') throw new ConflictException("Ce soutien n'a pas encore été payé.");
    if (sub.providerRef) {
      await this.provider.cancelSubscription(sub.providerRef, { atPeriodEnd: sub.status === 'active' }).catch((e) => this.providerError(e, sub.id, UNREACHABLE));
    }
    await this.prisma.subscription.updateMany({ where: { id, status: sub.status }, data: { status: 'cancelled', cancelledAt: new Date() } });
    return (await this.items([await this.owned(accountId, id)]))[0];
  }

  /** POST /subscriptions/:id/resume — a cancelled subscription renews again, while its paid period runs. */
  async resume(accountId: string, id: string): Promise<MySubscriptionItem> {
    const sub = await this.owned(accountId, id);
    if (sub.status === 'active') return (await this.items([sub]))[0];
    if (sub.status !== 'cancelled' || !sub.currentPeriodEnd || sub.currentPeriodEnd <= new Date()) {
      throw new ConflictException('Cet abonnement est terminé : abonnez-vous à nouveau depuis la page de soutien.');
    }
    if (sub.providerRef) await this.provider.resumeSubscription(sub.providerRef).catch((e) => this.providerError(e, sub.id, UNREACHABLE));
    try {
      await this.prisma.subscription.updateMany({ where: { id, status: 'cancelled' }, data: { status: 'active', cancelledAt: null } });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('Un autre abonnement est déjà actif sur ce soutien.');
      throw e;
    }
    return (await this.items([await this.owned(accountId, id)]))[0];
  }

  /** The caller's own subscription; anyone else's answers the same 404 as an unknown id. */
  private async owned(accountId: string, id: string): Promise<OwnedRow> {
    const sub = (await this.prisma.subscription.findFirst({ where: { id, supporterId: accountId }, include: { tier: TIER } })) as OwnedRow | null;
    if (!sub) throw new NotFoundException('Abonnement introuvable');
    return sub;
  }

  /** Titles and support pages, one query per scope kind. */
  private async items(rows: OwnedRow[]): Promise<MySubscriptionItem[]> {
    const ids = (scope: string) => [...new Set(rows.filter((r) => r.scope === scope).map((r) => r.scopeId))];
    const [workIds, accountIds] = [ids('project'), ids('profile')];
    const [works, accounts] = await Promise.all([
      workIds.length ? this.prisma.work.findMany({ where: { id: { in: workIds } }, select: { id: true, title: true, slug: true } }) : [],
      accountIds.length ? this.prisma.account.findMany({ where: { id: { in: accountIds } }, select: { id: true, displayName: true, profileSlug: true } }) : [],
    ]);
    const page = new Map<string, { title: string; path: string }>([
      ...works.map((w) => [w.id, { title: w.title, path: `/soutenir/oeuvre/${w.slug}` }] as const),
      ...accounts.map((a) => [a.id, { title: a.displayName, path: `/soutenir/profil/${a.profileSlug}` }] as const),
    ]);
    return rows.map((r) => ({
      id: r.id,
      scope: r.scope as SupportScope,
      scopeId: r.scopeId,
      scopeTitle: page.get(r.scopeId)?.title ?? 'Œuvre retirée',
      scopePath: page.get(r.scopeId)?.path ?? null,
      tier: r.tier,
      status: r.status as MySubscriptionItem['status'],
      startedAt: r.startedAt?.toISOString() ?? null,
      currentPeriodEnd: r.currentPeriodEnd?.toISOString() ?? null,
      cancelledAt: r.cancelledAt?.toISOString() ?? null,
    }));
  }

  /**
   * The fake's upgrade charge: the `invoice.paid` the provider would send for the difference over the rest
   * of the paid period, pushed signed through the real webhook path (the worker records the Earning).
   */
  private async simulateProration(sub: OwnedRow, tier: { id: string; priceCents: number }): Promise<void> {
    const periodEnd = Math.floor(sub.currentPeriodEnd!.getTime() / 1000);
    const now = Math.floor(Date.now() / 1000);
    const amount = Math.round(((tier.priceCents - sub.tier.priceCents) * Math.max(0, periodEnd - now)) / MONTH_S);
    if (amount <= 0) return;
    const payload = JSON.stringify({
      id: `evt_sim_${randomUUID()}`,
      object: 'event',
      type: 'invoice.paid',
      created: now,
      data: {
        object: {
          id: `in_sim_${randomUUID()}`,
          object: 'invoice',
          amount_paid: amount,
          currency: 'eur',
          parent: {
            type: 'subscription_details',
            subscription_details: { subscription: sub.providerRef, metadata: { subscriptionId: sub.id, tierId: tier.id } },
          },
          lines: { data: [{ period: { start: now, end: periodEnd } }] },
        },
      },
    });
    await this.events.ingest(Buffer.from(payload), this.provider.signEvent(payload));
  }

  private providerError(e: unknown, subscriptionId: string, message = "Le paiement n'a pas pu démarrer. Réessayez dans un instant."): never {
    if (e instanceof HttpException) throw e;
    this.logger.error(`provider call failed for subscription ${subscriptionId}: ${(e as Error).message}`);
    throw new BadGatewayException(message);
  }

  /**
   * The « paiement simulé » page's confirm (fake provider only, so never with a real key nor in
   * production), for the row's CURRENT checkout session only (a replaced page cannot pay). Builds the
   * `invoice.paid` the provider would send and pushes it, signed, through the real webhook path: the
   * activation and the earning then happen exactly as they would with Stripe.
   */
  async paySimulated(accountId: string, sessionId: string): Promise<void> {
    if (!this.provider.simulated) throw new NotFoundException();
    const sub = await this.prisma.subscription.findFirst({
      where: { checkoutRef: sessionId, supporterId: accountId },
      include: { tier: { select: { priceCents: true } } },
    });
    if (!sub) throw new NotFoundException('Paiement introuvable ou expiré.');
    if (sub.status !== 'pending') throw new ConflictException('Ce paiement a déjà été effectué.');

    const now = Math.floor(Date.now() / 1000);
    const payload = JSON.stringify({
      id: `evt_sim_${randomUUID()}`,
      object: 'event',
      type: 'invoice.paid',
      created: now,
      data: {
        object: {
          id: `in_sim_${randomUUID()}`,
          object: 'invoice',
          amount_paid: sub.tier.priceCents,
          currency: 'eur',
          parent: {
            type: 'subscription_details',
            subscription_details: { subscription: `sub_sim_${sub.id}`, metadata: { subscriptionId: sub.id, tierId: sub.tierId } },
          },
          lines: { data: [{ period: { start: now, end: now + MONTH_S } }] },
        },
      },
    });
    await this.events.ingest(Buffer.from(payload), this.provider.signEvent(payload));
  }
}

function toDto(s: {
  id: string;
  scope: string;
  scopeId: string;
  tierId: string;
  status: string;
  startedAt: Date | null;
  currentPeriodEnd: Date | null;
}): SubscriptionDto {
  return {
    id: s.id,
    scope: s.scope as SupportScope,
    scopeId: s.scopeId,
    tierId: s.tierId,
    status: s.status as SubscriptionDto['status'],
    startedAt: s.startedAt?.toISOString() ?? null,
    currentPeriodEnd: s.currentPeriodEnd?.toISOString() ?? null,
  };
}
