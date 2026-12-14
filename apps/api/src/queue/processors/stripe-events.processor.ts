import { Injectable, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import type { StripeEventJob } from '@encre-et-plume/shared';
import type { JobProcessor } from '../job-processor';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { applyPaymentEvent, type Notice } from '../../payments/ledger';
import { paymentsSimulated, type ProviderEvent } from '../../payments/payment-provider';
import { resolveSupportScope } from '../../payments/scope';
import { endLapsedSubscriptions } from '../../payments/entitlement';

/**
 * MR-4: the fake provider's clock, a repeatable job on this queue (registered by PaymentsModule while the
 * fake is in use). ponytail: a job name beats a second queue + processor for one updateMany.
 */
export const SUBSCRIPTION_LAPSE_JOB = 'subscription-lapse';

/**
 * MR-1 / MR-3: applies a stored provider event (PaymentEvent) — the money write of CLAUDE.md « Payments are
 * queue + DB-transaction + idempotent ». ONE Postgres transaction claims the event (processedAt null →
 * now, the idempotency key: a concurrent duplicate blocks on the row and then matches nothing) and does
 * the money write; any failure rolls both back and BullMQ retries, then dead-letters. The creator's
 * notice (new supporter, or a donation) runs after commit, best-effort.
 */
@Injectable()
export class StripeEventsProcessor implements JobProcessor<StripeEventJob> {
  readonly queue = 'stripe-events' as const;
  private readonly logger = new Logger(StripeEventsProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  async process(data: StripeEventJob, job: Job): Promise<void> {
    if (job?.name === SUBSCRIPTION_LAPSE_JOB) {
      // A real provider ends subscriptions with its own events; a repeatable left over from a fake era is inert.
      if (paymentsSimulated()) {
        const ended = await endLapsedSubscriptions(this.prisma);
        if (ended) this.logger.log(`subscription-lapse: ended=${ended}`);
      }
      return;
    }
    const { eventId } = data;
    const notice = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.paymentEvent.updateMany({ where: { eventId, processedAt: null }, data: { processedAt: new Date() } });
      if (claimed.count === 0) return null; // already applied
      const row = await tx.paymentEvent.findUniqueOrThrow({ where: { eventId }, select: { payload: true } });
      return applyPaymentEvent(tx, row.payload as unknown as ProviderEvent);
    });
    if (notice) await this.notifyOwner(notice);
  }

  private async notifyOwner(a: Notice): Promise<void> {
    try {
      const target = await resolveSupportScope(this.prisma, a.scope, a.scopeId);
      if (!target?.ownerId) return;
      const onWork = a.scope === 'project';
      await this.notifications.create(
        a.kind === 'donation'
          ? {
              recipientId: target.ownerId,
              type: 'donation',
              refId: a.donationId,
              sourceUserId: a.donorId,
              // Whole euros (the donation DTO allows nothing else).
              message: onWork
                ? `${a.donorName} a fait un don de ${a.amountCents / 100} € à « ${target.title} »`
                : `${a.donorName} vous a fait un don de ${a.amountCents / 100} €`,
            }
          : {
              recipientId: target.ownerId,
              type: 'support',
              sourceUserId: a.supporterId,
              message: onWork
                ? `${a.supporterName} soutient « ${target.title} » (palier ${a.tierName})`
                : `${a.supporterName} vous soutient (palier ${a.tierName})`,
            },
      );
    } catch (e) {
      // Ids only: names and amounts stay out of the logs (RGPD).
      this.logger.error(`support notice failed for ${a.scope} ${a.scopeId}: ${(e as Error).message}`);
    }
  }
}
