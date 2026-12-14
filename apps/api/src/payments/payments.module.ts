import { Module } from '@nestjs/common';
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

/**
 * MR-1 payments: support tiers, subscriptions, the provider seam and the webhook; MR-2 goals; MR-3 donations. The money write
 * itself is the `stripe-events` worker (queue/processors/stripe-events.processor.ts → ledger.ts).
 * QueueService comes from the @Global QueueModule.
 */
@Module({
  imports: [
    JwtModule.register({ secret: getJwtSecret(), signOptions: { expiresIn: '7d' } }),
    BlocksModule, // MC-10 visibility gate on support pages / subscribing
    MessagingModule, // MR-3: « Remercier » is an MC-9 direct message
  ],
  controllers: [TiersController, GoalsController, SubscriptionsController, DonationsController, WebhooksController],
  providers: [
    { provide: PAYMENT_PROVIDER, useFactory: () => createPaymentProvider() },
    PaymentEventsService,
    TiersService,
    GoalsService,
    SubscriptionsService,
    DonationsService,
    PrismaService,
    RedisService,
    SessionGuard,
    OptionalSessionGuard,
    AgeGateService, // DR-10 visibility gate (18+ works)
  ],
})
export class PaymentsModule {}
