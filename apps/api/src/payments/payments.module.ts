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
import { PayoutsService } from './payouts.service';
import { PayoutsController } from './payouts.controller';
import { RefundsService } from './refunds.service';
import { MyPaymentsController } from './my-payments.controller';
import { AdminFinanceService } from './admin-finance.service';
import { AdminFinanceController } from './admin-finance.controller';
import { NotificationsModule } from '../notifications/notifications.module';
import { EmailModule } from '../email/email.module';
import { MONEY_REDRIVE_JOB, PAYOUT_RUN_JOB, RECONCILE_JOB } from './payouts';
import { ERASED_BALANCE_FORFEIT_JOB } from './erased-balance';
import { assertReceiptFont } from './receipts';
import { QueueService } from '../queue/queue.service';
import { SUBSCRIPTION_RENEWAL_JOB } from '../queue/processors/stripe-events.processor';
import type { PaymentProvider } from './payment-provider';

/**
 * MR-1 payments: support tiers, subscriptions, the provider seam and the webhook; MR-2 goals; MR-3 donations;
 * MR-4 subscriptions management (« Mes abonnements », the owner's roster); MR-5 the « Revenus » read-side; MR-6 « Versements »
 * (payouts: the transfer is the `payouts` worker's, queue/processors/payouts.processor.ts); MR-7 « Mes paiements » (receipts,
 * refund requests; a refund is the `payouts` worker's `refund` job, payments/refunds.ts). The money write itself is the
 * `stripe-events` worker (queue/processors/stripe-events.processor.ts → ledger.ts). AD-12 « Finances »: the admin's
 * financial administration over all of it (admin-finance.controller.ts).
 * QueueService comes from the @Global QueueModule.
 */
@Module({
  imports: [
    JwtModule.register({ secret: getJwtSecret(), signOptions: { expiresIn: '7d' } }),
    BlocksModule, // MC-10 visibility gate on support pages / subscribing
    MessagingModule, // MR-3: « Remercier » is an MC-9 direct message
    NotificationsModule, // MR-7: a refund decision is told to the payer
    EmailModule, // MR-7: …and e-mailed (F-16)
  ],
  controllers: [
    TiersController,
    GoalsController,
    SubscriptionsController,
    SubscribersController,
    DonationsController,
    WebhooksController,
    RevenueController,
    PayoutsController,
    MyPaymentsController,
    AdminFinanceController, // AD-12 « Finances » (admin only)
  ],
  providers: [
    { provide: PAYMENT_PROVIDER, useFactory: () => createPaymentProvider() },
    PaymentEventsService,
    TiersService,
    GoalsService,
    SubscriptionsService,
    DonationsService,
    SubscribersService,
    RevenueService, // MR-5 « Revenus » read-side
    PayoutsService, // MR-6 « Versements »
    RefundsService, // MR-7 « Mes paiements » (receipts, refund requests) + AD-12's refund seam
    AdminFinanceService, // AD-12
    PrismaService,
    RedisService,
    SessionGuard,
    OptionalSessionGuard,
    AgeGateService, // DR-10 visibility gate (18+ works)
  ],
  exports: [AdminFinanceService], // the admin home's counts
})
export class PaymentsModule implements OnModuleInit {
  constructor(
    private readonly queue: QueueService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  /**
   * The money crons (BullMQ dedupes a repeatable; API and worker both register them). MR-6: the automatic
   * payout on the 1st of each month, 06:00 UTC. MR-4: the fake provider charges no card, so its renewals are a
   * repeatable job too; a real provider's own renewal events do that instead.
   */
  async onModuleInit(): Promise<void> {
    assertReceiptFont(); // MR-7: fail fast at boot (API and worker), not at a payer's receipt download
    try {
      await this.queue.schedule('payouts', PAYOUT_RUN_JOB, {}, { pattern: '0 6 1 * *' });
      // The dead-letter re-drive: payment events and payouts a lost or exhausted job left behind.
      await this.queue.schedule('payouts', MONEY_REDRIVE_JOB, {}, { pattern: '*/10 * * * *' });
      // The daily reconciliation of yesterday (UTC) against the provider: alerts, never corrects.
      await this.queue.schedule('payouts', RECONCILE_JOB, {}, { pattern: '0 5 * * *' });
      // MR-6 × F-14: an erased account's unpaid balance goes to the platform once the hold after its erasure is over.
      await this.queue.schedule('payouts', ERASED_BALANCE_FORFEIT_JOB, {}, { pattern: '30 5 * * *' });
      if (this.provider.simulated) await this.queue.schedule('stripe-events', SUBSCRIPTION_RENEWAL_JOB, {}, { pattern: '*/5 * * * *' });
    } catch {
      // Non-fatal, like the other crons: Redis may be unavailable at boot; the lazy renewal on the
      // supporter's own reads and new checkouts still applies.
    }
  }
}
