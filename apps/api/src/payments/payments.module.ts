import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from '../auth/jwt-secret';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { SessionGuard } from '../auth/guards/session.guard';
import { OptionalSessionGuard } from '../auth/guards/optional-session.guard';
import { PAYMENT_PROVIDER, createPaymentProvider } from './payment-provider';
import { PaymentEventsService } from './payment-events.service';
import { TiersService } from './tiers.service';
import { SubscriptionsService } from './subscriptions.service';
import { TiersController } from './tiers.controller';
import { SubscriptionsController } from './subscriptions.controller';
import { WebhooksController } from './webhooks.controller';

/**
 * MR-1 payments: support tiers, subscriptions, the provider seam and the webhook. The money write
 * itself is the `stripe-events` worker (queue/processors/stripe-events.processor.ts → ledger.ts).
 * QueueService comes from the @Global QueueModule.
 */
@Module({
  imports: [JwtModule.register({ secret: getJwtSecret(), signOptions: { expiresIn: '7d' } })],
  controllers: [TiersController, SubscriptionsController, WebhooksController],
  providers: [
    { provide: PAYMENT_PROVIDER, useFactory: () => createPaymentProvider() },
    PaymentEventsService,
    TiersService,
    SubscriptionsService,
    PrismaService,
    RedisService,
    SessionGuard,
    OptionalSessionGuard,
  ],
})
export class PaymentsModule {}
