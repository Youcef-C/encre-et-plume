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
import type { CreateSubscriptionRequest, CreateSubscriptionResponse, SubscriptionDto, SupportScope } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AgeGateService } from '../age-gate/age-gate.service';
import { BlocksService } from '../blocks/blocks.service';
import { PAYMENT_PROVIDER, webOrigin, type PaymentProvider } from './payment-provider';
import { PaymentEventsService } from './payment-events.service';
import { assertScopeVisible, resolveSupportScope } from './scope';

const MONTH_S = 30 * 24 * 3600;
const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === 'P2002';

/** MR-1 subscribe: a pending row, then the provider's hosted checkout. Activation is the worker's job. */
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
    for (let attempt = 0; ; attempt++) {
      const mine = await this.prisma.subscription.findMany({
        where: { supporterId: accountId, scope, scopeId, status: { in: ['pending', 'active'] } },
      });
      // One active subscription per scope (also a partial unique index); changing tier is MR-4.
      if (mine.some((s) => s.status === 'active')) throw new ConflictException('Vous soutenez déjà avec un abonnement actif.');
      if (mine[0]) return mine[0];
      try {
        return await this.prisma.subscription.create({ data: { supporterId: accountId, scope, scopeId, tierId } });
      } catch (e) {
        if (!isUniqueViolation(e) || attempt > 0) throw e;
      }
    }
  }

  private providerError(e: unknown, subscriptionId: string): never {
    if (e instanceof HttpException) throw e;
    this.logger.error(`checkout failed for subscription ${subscriptionId}: ${(e as Error).message}`);
    throw new BadGatewayException("Le paiement n'a pas pu démarrer. Réessayez dans un instant.");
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
