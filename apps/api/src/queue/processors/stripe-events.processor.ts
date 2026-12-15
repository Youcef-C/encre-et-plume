import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import type { StripeEventJob } from '@encre-et-plume/shared';
import type { JobProcessor } from '../job-processor';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { applyPaymentEvent, type Notice } from '../../payments/ledger';
import { PAYMENT_PROVIDER, paymentsSimulated, type PaymentProvider, type ProviderEvent } from '../../payments/payment-provider';
import { QueueService } from '../queue.service';
import { RedisService } from '../../redis/redis.service';
import { MUTEX_S, subscriptionMutex } from '../../payments/subscriptions.service';
import { randomUUID } from 'node:crypto';
import { resolveSupportScope } from '../../payments/scope';
import { renewLapsedSimulated } from '../../payments/ledger';
import { EmailService } from '../../email/email.service';
import { euros, frDay } from '../../email/format';
import { webOrigin } from '../../payments/payment-provider';

/**
 * MR-4: the fake provider's renewals, a repeatable job on this queue (registered by PaymentsModule while
 * the fake is in use). ponytail: a job name beats a second queue + processor.
 */
export const SUBSCRIPTION_RENEWAL_JOB = 'subscription-renewal';
/** MR-4 × MR-6: an upgrade paid → the provider subscription's tier tag (its next invoices). */
export const SUBSCRIPTION_RETAG_JOB = 'subscription-retag';
interface RetagJob {
  subscriptionId: string;
}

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
    private readonly queues?: QueueService,
    @Inject(PAYMENT_PROVIDER) private readonly provider?: PaymentProvider,
    private readonly redis?: RedisService,
    // F-16: the money e-mails. Typed optional for the older specs; Nest still injects it (no @Optional).
    private readonly email?: EmailService,
  ) {}

  async process(data: StripeEventJob | RetagJob, job: Job): Promise<void> {
    if (job?.name === SUBSCRIPTION_RETAG_JOB) return this.retag((data as RetagJob).subscriptionId);
    if (job?.name === SUBSCRIPTION_RENEWAL_JOB) {
      // A real provider renews with its own events; a repeatable left over from a fake era is inert.
      if (paymentsSimulated()) {
        const renewed = await renewLapsedSimulated(this.prisma);
        if (renewed) this.logger.log(`subscription-renewal: renewed=${renewed}`);
      }
      return;
    }
    const { eventId } = data as StripeEventJob;
    const notice = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.paymentEvent.updateMany({ where: { eventId, processedAt: null }, data: { processedAt: new Date() } });
      if (claimed.count === 0) return null; // already applied
      const row = await tx.paymentEvent.findUniqueOrThrow({ where: { eventId }, select: { payload: true } });
      return applyPaymentEvent(tx, row.payload as unknown as ProviderEvent);
    });
    if (notice?.kind === 'retag') {
      const { kind: _, ...retag } = notice;
      await this.queues!.enqueue<RetagJob>('stripe-events', SUBSCRIPTION_RETAG_JOB, retag, { idempotencyKey: `retag-${eventId}`, attempts: 5, backoffMs: 30_000 });
    } else if (notice?.kind === 'payout_failed') {
      await this.notifyBankFailure(notice, eventId);
    } else if (notice?.kind === 'payment_failed') {
      await this.mailPaymentFailed(notice, eventId);
    } else if (notice) await this.notifyOwner(notice, eventId);
  }

  /** F-16 (mandatory, money): the supporter whose renewal the bank refused; each provider retry that fails is a relance. Best-effort, after commit. */
  private async mailPaymentFailed(n: Extract<Notice, { kind: 'payment_failed' }>, eventId: string): Promise<void> {
    try {
      const page = await resolveSupportScope(this.prisma, n.scope, n.scopeId);
      await this.email?.sendToAccount(
        'payment_failed',
        n.supporterId,
        {
          pageTitle: page?.title ?? '',
          amount: euros(n.amountCents),
          attempt: String(n.attempt),
          nextAttempt: n.nextAttemptAt ? frDay(new Date(n.nextAttemptAt * 1000)) : undefined,
          url: `${webOrigin()}/mes-abonnements`,
        },
        { idempotencyKey: `payment-failed-${eventId}` },
      );
    } catch (e) {
      this.logger.error(`payment failure e-mail failed for event ${eventId}: ${(e as Error).message}`);
    }
  }

  /**
   * The provider subscription's tag follows the row: the tier its next renewal bills (a downgrade scheduled
   * since wins). Under the MR-4 change mutex (Redis, no transaction open across the provider call), so a tier
   * change in progress and this never interleave; taken, or a provider failure: rejected, the queue retries.
   */
  private async retag(subscriptionId: string): Promise<void> {
    const key = subscriptionMutex(subscriptionId);
    const token = randomUUID();
    if (!(await this.redis!.setNx(key, token, MUTEX_S))) throw new Error(`subscription ${subscriptionId} is being changed`);
    try {
      const sub = await this.prisma.subscription.findUnique({ where: { id: subscriptionId }, select: { providerRef: true, status: true, tierId: true, nextTierId: true } });
      if (!sub?.providerRef || sub.status === 'cancelled') return;
      await this.provider!.retagTier(sub.providerRef, subscriptionId, sub.nextTierId ?? sub.tierId);
    } finally {
      await this.redis!.delIfEquals(key, token);
    }
  }

  /** MR-6: best-effort, like the other notices (the flag on the payout is the record). F-16: the same sentence by e-mail. */
  private async notifyBankFailure(n: Extract<Notice, { kind: 'payout_failed' }>, eventId: string): Promise<void> {
    const message = `Votre banque a refusé le virement de ${euros(n.netCents)} : vérifiez votre IBAN dans Revenus, onglet Versements. La somme reste à votre disposition.`;
    try {
      await this.email?.sendToAccount('payout_failed', n.creatorId, { notice: message, url: `${webOrigin()}/revenus/versements` }, { idempotencyKey: `payout-bank-failed-${eventId}` });
    } catch (e) {
      this.logger.error(`payout ${n.payoutId} bank failure e-mail failed: ${(e as Error).message}`);
    }
    try {
      await this.notifications.create({ recipientId: n.creatorId, type: 'payout', refId: n.payoutId, message });
    } catch (e) {
      this.logger.error(`payout ${n.payoutId} bank failure notice failed: ${(e as Error).message}`);
    }
  }

  private async notifyOwner(a: Extract<Notice, { kind: 'subscription' | 'donation' }>, eventId: string): Promise<void> {
    try {
      const target = await resolveSupportScope(this.prisma, a.scope, a.scopeId);
      if (!target?.ownerId) return;
      const onWork = a.scope === 'project';
      // Whole euros for a donation (the donation DTO allows nothing else).
      const message =
        a.kind === 'donation'
          ? onWork
            ? `${a.donorName} a fait un don de ${a.amountCents / 100} € à « ${target.title} »`
            : `${a.donorName} vous a fait un don de ${a.amountCents / 100} €`
          : onWork
            ? `${a.supporterName} soutient « ${target.title} » (palier ${a.tierName})`
            : `${a.supporterName} vous soutient (palier ${a.tierName})`;
      // F-16 (opt-out « Soutiens & réactions »): the same sentence by e-mail; a donation keyed by itself, a first activation by its event.
      await this.email
        ?.sendToAccount(
          'support_received',
          target.ownerId,
          { kind: a.kind, notice: message, url: `${webOrigin()}${a.kind === 'donation' ? '/revenus/dons' : '/revenus'}` },
          { idempotencyKey: `support-received-${a.kind === 'donation' ? a.donationId : eventId}` },
        )
        .catch((e: Error) => this.logger.error(`support e-mail failed for ${a.scope} ${a.scopeId}: ${e.message}`));
      await this.notifications.create(
        a.kind === 'donation'
          ? { recipientId: target.ownerId, type: 'donation', refId: a.donationId, sourceUserId: a.donorId, message }
          : { recipientId: target.ownerId, type: 'support', sourceUserId: a.supporterId, message },
      );
    } catch (e) {
      // Ids only: names and amounts stay out of the logs (RGPD).
      this.logger.error(`support notice failed for ${a.scope} ${a.scopeId}: ${(e as Error).message}`);
    }
  }
}
