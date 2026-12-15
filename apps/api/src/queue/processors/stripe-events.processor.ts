import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import type { StripeEventJob } from '@encre-et-plume/shared';
import type { JobProcessor } from '../job-processor';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { applyPaymentEvent, type EventHints, type Notice } from '../../payments/ledger';
import { PAYMENT_PROVIDER, paymentsSimulated, type PaymentProvider, type ProviderEvent } from '../../payments/payment-provider';
import { QueueService } from '../queue.service';
import { RedisService } from '../../redis/redis.service';
import { MUTEX_S, subscriptionMutex } from '../../payments/subscriptions.service';
import { randomUUID } from 'node:crypto';
import { resolveSupportScope } from '../../payments/scope';
import { renewLapsedSimulated } from '../../payments/ledger';
import { announceReachedGoals } from '../../payments/goals';
import type { SupportScope } from '@encre-et-plume/shared';
import { EmailService } from '../../email/email.service';
import { euros, frDay } from '../../email/format';
import { enqueueRefund, eurosLabel, tellRefundFailed } from '../../payments/refunds';
import { frenchDate } from '../../payments/receipts';
import { receiptNumberLabel } from '@encre-et-plume/shared';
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
    const hints = await this.hintsFor(eventId);
    const notices = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.paymentEvent.updateMany({ where: { eventId, processedAt: null }, data: { processedAt: new Date() } });
      if (claimed.count === 0) return []; // already applied
      const row = await tx.paymentEvent.findUniqueOrThrow({ where: { eventId }, select: { payload: true } });
      return applyPaymentEvent(tx, row.payload as unknown as ProviderEvent, hints);
    });
    for (const notice of notices) {
      if (notice.kind === 'retag') {
        const { kind: _, ...retag } = notice;
        await this.queues!.enqueue<RetagJob>('stripe-events', SUBSCRIPTION_RETAG_JOB, retag, { idempotencyKey: `retag-${eventId}`, attempts: 5, backoffMs: 30_000 });
        await this.goals(await this.prisma.subscription.findUnique({ where: { id: notice.subscriptionId }, select: { scope: true, scopeId: true } }).catch(() => null)); // MR-2: an upgrade raised the amount
      } else if (notice.kind === 'payout_failed') await this.notifyBankFailure(notice, eventId);
      else if (notice.kind === 'payment_failed') await this.mailPaymentFailed(notice, eventId);
      else if (notice.kind === 'receipt') await this.sendReceipt(notice.paymentId);
      else if (notice.kind === 'closed_refund') await this.refundClosed(notice);
      else if (notice.kind === 'refund_failed') await tellRefundFailed({ prisma: this.prisma, notifications: this.notifications, email: this.email! }, notice.refundId);
      else {
        await this.notifyOwner(notice, eventId);
        if (notice.kind === 'subscription') await this.goals(notice); // MR-2: a new supporter raised the amount
      }
    }
  }

  /**
   * MR-7 fix round 1: what the money write needs from the provider, asked HERE, before its transaction (no transaction
   * spans a provider call). A subscription charge records the provider payment behind its invoice (disputes and
   * dashboard refunds find the charge by it); a refund or a dispute on a provider payment no Payment is linked to yet
   * gets the invoice it paid. A provider failure rejects: the queue retries, nothing is written.
   */
  private async hintsFor(eventId: string): Promise<EventHints> {
    if (!this.provider) return {};
    const row = await this.prisma.paymentEvent.findUnique({ where: { eventId }, select: { payload: true, processedAt: true } });
    if (!row || row.processedAt) return {};
    const event = row.payload as unknown as ProviderEvent;
    const o = event.data.object as {
      id: string;
      payment_intent?: string | { id: string } | null;
      metadata?: { refundId?: string } | null;
      parent?: { subscription_details?: { metadata?: { subscriptionId?: string } | null } | null } | null;
    };
    if (event.type === 'invoice.paid') {
      if (!o.parent?.subscription_details?.metadata?.subscriptionId) return {};
      return { paymentIntentRef: await this.provider.invoicePaymentIntent(o.id) };
    }
    if (!event.type.startsWith('refund.') && !event.type.startsWith('charge.dispute.')) return {};
    const pi = typeof o.payment_intent === 'string' ? o.payment_intent : (o.payment_intent?.id ?? null);
    if (!pi || o.metadata?.refundId) return {}; // ours carry their refund id
    if (await this.prisma.payment.findFirst({ where: { paymentIntentRef: pi }, select: { id: true } })) return {};
    return { invoiceRef: await this.provider.paymentIntentInvoice(pi) };
  }

  /**
   * MR-7: the receipt, e-mailed once (keyed by the payment), best-effort: the PDF stays in « Mes paiements ».
   * Ids only in the logs.
   */
  private async sendReceipt(paymentId: string): Promise<void> {
    try {
      const p = await this.prisma.payment.findUnique({
        where: { id: paymentId },
        select: { description: true, amountCents: true, receiptNumber: true, paidAt: true, withdrawalWaivedAt: true, payer: { select: { email: true, displayName: true, deletedAt: true } } },
      });
      if (!p?.receiptNumber || !p.paidAt || p.payer.deletedAt) return;
      // The receipt's own frozen lines (the PDF says the same).
      await this.email!.send(
        'payment_receipt',
        p.payer.email,
        {
          displayName: p.payer.displayName,
          receiptNumber: receiptNumberLabel(p.receiptNumber),
          date: frenchDate(p.paidAt),
          description: p.description,
          amount: eurosLabel(p.amountCents),
          paymentsUrl: `${webOrigin()}/mes-paiements`,
          // C. conso L221-13: the express request and the acknowledged loss of withdrawal, confirmed with the receipt
          // (COUNSEL REVIEW of the wording).
          ...(p.withdrawalWaivedAt && {
            waiver: `Le ${frenchDate(p.withdrawalWaivedAt)}, vous avez demandé l'accès immédiat aux contenus de cet abonnement et reconnu perdre votre droit de rétractation (article L. 221-28 du Code de la consommation).`,
          }),
        },
        { idempotencyKey: `receipt-${paymentId}` },
      );
    } catch (e) {
      this.logger.error(`receipt of payment ${paymentId} not sent: ${(e as Error).message}`);
    }
  }

  /**
   * MR-7 × F-14: a payment to a page or work nobody is left to receive. The refund job is queued (a lost enqueue is
   * picked up by the money re-drive) and the payer told, best-effort; an erased payer is told nothing. The page is
   * never named after an erased creator.
   */
  private async refundClosed(n: Extract<Notice, { kind: 'closed_refund' }>): Promise<void> {
    await enqueueRefund(this.queues!, n.refundId).catch((e: Error) => this.logger.error(`refund ${n.refundId} not queued (the re-drive will): ${e.message}`));
    try {
      const p = await this.prisma.payment.findUnique({
        where: { id: n.paymentId },
        select: { kind: true, scope: true, scopeId: true, amountCents: true, payerId: true, payer: { select: { email: true, displayName: true, deletedAt: true } } },
      });
      if (!p || p.payer.deletedAt) return;
      const work = p.scope === 'project' ? await this.prisma.work.findUnique({ where: { id: p.scopeId }, select: { title: true } }) : null;
      const page = work ? `La page de soutien de « ${work.title} »` : 'La page de soutien que vous avez choisie';
      const notice = `${page} a fermé : votre paiement de ${eurosLabel(p.amountCents)} vous est remboursé intégralement${p.kind === 'subscription' ? ', et aucun autre prélèvement ne sera effectué' : ''}.`;
      await this.notifications.create({ recipientId: p.payerId, type: 'payment', refId: n.paymentId, message: notice });
      await this.email!.send('refund_update', p.payer.email, { displayName: p.payer.displayName, notice }, { idempotencyKey: `refund-notice-${n.refundId}` });
    } catch (e) {
      this.logger.error(`refund ${n.refundId} notice failed: ${(e as Error).message}`);
    }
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

  /** MR-2: a goal the scope now reaches is announced once. Best-effort: the money is already committed. */
  private async goals(s: { scope: string; scopeId: string } | null): Promise<void> {
    if (!s || !this.queues) return;
    try {
      await announceReachedGoals(this.prisma, this.queues, s.scope as SupportScope, s.scopeId);
    } catch (e) {
      this.logger.error(`goal check failed for ${s.scope} ${s.scopeId}: ${(e as Error).message}`);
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
