import { Inject, Module, OnModuleInit } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from '../auth/jwt-secret';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { SessionGuard } from '../auth/guards/session.guard';
import { OptionalSessionGuard } from '../auth/guards/optional-session.guard';
import { AgeGateService } from '../age-gate/age-gate.service';
import { BlocksModule } from '../blocks/blocks.module';
import { MessagingModule } from '../messaging/messaging.module';
import { PAYMENT_PROVIDER, createPaymentProvider } from './payment-provider';
import { PaymentEventsService } from './payment-events.service';
import { TiersService } from './tiers.service';
import { SubscriptionsService } from './subscriptions.service';
import { GoalsService } from './goals.service';
import { GoalsController } from './goals.controller';
import { TiersController } from './tiers.controller';
import { SubscriptionsController } from './subscriptions.controller';
import { WebhooksController } from './webhooks.controller';
import { DonationsService } from './donations.service';
import { DonationsController } from './donations.controller';
import { SubscribersService } from './subscribers.service';
import { SubscribersController } from './subscribers.controller';
import { RevenueService } from './revenue.service';
import { RevenueController } from './revenue.controller';
import { QueueService } from '../queue/queue.service';
import { SUBSCRIPTION_RENEWAL_JOB } from '../queue/processors/stripe-events.processor';
import type { PaymentProvider } from './payment-provider';

/**
 * MR-1 payments: support tiers, subscriptions, the provider seam and the webhook; MR-2 goals; MR-3 donations;
 * MR-4 subscriptions management (« Mes abonnements », the owner's roster); MR-5 the « Revenus » read-side. The money write itself is the
 * `stripe-events` worker (queue/processors/stripe-events.processor.ts → ledger.ts).
 * QueueService comes from the @Global QueueModule.
 */
@Module({
  imports: [
    JwtModule.register({ secret: getJwtSecret(), signOptions: { expiresIn: '7d' } }),
    BlocksModule, // MC-10 visibility gate on support pages / subscribing
    MessagingModule, // MR-3: « Remercier » is an MC-9 direct message
  ],
  controllers: [TiersController, GoalsController, SubscriptionsController, SubscribersController, DonationsController, WebhooksController, RevenueController],
  providers: [
    { provide: PAYMENT_PROVIDER, useFactory: () => createPaymentProvider() },
    PaymentEventsService,
    TiersService,
    GoalsService,
    SubscriptionsService,
    DonationsService,
    SubscribersService,
    RevenueService, // MR-5 « Revenus » read-side
    PrismaService,
    RedisService,
    SessionGuard,
    OptionalSessionGuard,
    AgeGateService, // DR-10 visibility gate (18+ works)
  ],
})
export class PaymentsModule implements OnModuleInit {
  constructor(
    private readonly queue: QueueService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  /**
   * MR-4: the fake provider charges no card, so its renewals are a repeatable job (BullMQ dedupes the
   * repeatable; API and worker both register it). A real provider's own renewal events do that instead.
   */
  async onModuleInit(): Promise<void> {
    if (!this.provider.simulated) return;
    try {
      await this.queue.schedule('stripe-events', SUBSCRIPTION_RENEWAL_JOB, {}, { pattern: '*/5 * * * *' });
    } catch {
      // Non-fatal, like the other crons: Redis may be unavailable at boot; the lazy renewal on the
      // supporter's own reads and new checkouts still applies.
    }
  }
}
