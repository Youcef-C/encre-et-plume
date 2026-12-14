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
import { PAYMENT_PROVIDER, webOrigin, type PaymentProvider } from './payment-provider';
import { PaymentEventsService } from './payment-events.service';
import { resolveSupportScope } from './scope';

const MONTH_S = 30 * 24 * 3600;

/** MR-1 subscribe: a pending row, then the provider's hosted checkout. Activation is the worker's job. */
@Injectable()
export class SubscriptionsService {
  private readonly logger = new Logger(SubscriptionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly events: PaymentEventsService,
  ) {}

  async create(accountId: string, dto: CreateSubscriptionRequest): Promise<CreateSubscriptionResponse> {
    const { scope, scopeId, tierId } = dto;
    const tier = await this.prisma.supportTier.findFirst({ where: { id: tierId, scope, scopeId, deletedAt: null } });
    if (!tier) throw new BadRequestException('Ce palier ne fait pas partie de ce soutien.');
    const target = await resolveSupportScope(this.prisma, scope, scopeId);
    if (!target) throw new NotFoundException('Soutien introuvable');
    if (target.ownerId === accountId) throw new ForbiddenException('Vous ne pouvez pas vous soutenir vous-même.');

    const mine = await this.prisma.subscription.findMany({
      where: { supporterId: accountId, scope, scopeId, status: { in: ['pending', 'active'] } },
      orderBy: { createdAt: 'desc' },
    });
    // One active subscription per scope (also a partial unique index); changing tier is MR-4.
    if (mine.some((s) => s.status === 'active')) throw new ConflictException('Vous soutenez déjà avec un abonnement actif.');
    // An abandoned checkout is reused rather than piling up pending rows.
    const sub = mine[0]
      ? await this.prisma.subscription.update({ where: { id: mine[0].id }, data: { tierId } })
      : await this.prisma.subscription.create({ data: { supporterId: accountId, scope, scopeId, tierId } });

    const page = `${webOrigin()}${target.path}`;
    let checkoutUrl: string;
    try {
      checkoutUrl = await this.provider.createSubscriptionCheckout({
        subscriptionId: sub.id,
        amountCents: tier.priceCents,
        label: `${tier.name} (${target.title})`,
        successUrl: `${page}?paiement=ok`,
        cancelUrl: `${page}?paiement=annule`,
      });
    } catch (e) {
      if (e instanceof HttpException) throw e;
      this.logger.error(`checkout failed for subscription ${sub.id}: ${(e as Error).message}`);
      throw new BadGatewayException("Le paiement n'a pas pu démarrer. Réessayez dans un instant.");
    }
    return { subscription: toDto(sub), checkoutUrl };
  }

  /**
   * The « paiement simulé » page's confirm (fake provider only, so never with a real key nor in
   * production). Builds the `invoice.paid` the provider would send and pushes it, signed, through the
   * real webhook path: the activation and the earning then happen exactly as they would with Stripe.
   */
  async paySimulated(accountId: string, subscriptionId: string): Promise<void> {
    if (!this.provider.simulated) throw new NotFoundException();
    const sub = await this.prisma.subscription.findFirst({
      where: { id: subscriptionId, supporterId: accountId },
      include: { tier: { select: { priceCents: true } } },
    });
    if (!sub) throw new NotFoundException('Abonnement introuvable');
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
            subscription_details: { subscription: `sub_sim_${sub.id}`, metadata: { subscriptionId: sub.id } },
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
