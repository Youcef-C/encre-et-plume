import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Job } from 'bullmq';
import type { JobProcessor } from '../job-processor';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { QueueService } from '../queue.service';
import { MetricsService } from '../../observability/metrics.service';
import { PAYMENT_PROVIDER, PayoutRejectedError, type PaymentProvider } from '../../payments/payment-provider';
import { MONEY_REDRIVE_JOB, PAYOUT_JOB, PAYOUT_RUN_JOB, RECONCILE_JOB, failPayout, redriveMoney, runScheduledPayouts } from '../../payments/payouts';
import { reconcile } from '../../payments/reconciliation';
import { ERASED_BALANCE_FORFEIT_JOB, forfeitErasedBalances } from '../../payments/erased-balance';
import { EmailService } from '../../email/email.service';
import { euros } from '../../email/format';
import { webOrigin } from '../../payments/payment-provider';
import { REFUND_JOB, executeRefund, tellRefundFailed } from '../../payments/refunds';
import { NotificationsService } from '../../notifications/notifications.service';

/** One payout's provider calls (list + create transfer: 2 x 2 attempts x 15 s) and the database, with room. */
const PAYOUT_MUTEX_S = 120;

/**
 * MR-6: the `payouts` queue.
 * - `payout`: one payout's transfer. A Redis mutex (not a database transaction) spans the provider call;
 *   the provider moves the money once per payout id (its idempotency key, and the transfer group found
 *   again on a retry); then one guarded update marks it paid. Refused for good → failed, its shares back
 *   in the balance.
 * - `payout-run` (the 1st of each month): every verified method's unpaid shares earned before the month
 *   began, settled and queued like a withdrawal.
 * - `money-redrive` (every 10 minutes): payouts.ts redriveMoney (fresh keys, bounded, least recently re-driven first).
 * - `reconcile` (daily): the ledger against the provider's own record (payments/reconciliation.ts); it
 *   alerts, it never corrects money.
 * - `refund` (MR-7): one refund asked of the provider under a Redis mutex, then settled in one transaction
 *   (payments/refunds.ts executeRefund).
 * - `erased-balance-forfeit` (daily, MR-6 × F-14): an erased account's unpaid balance, once the hold after its erasure
 *   is over, moves to the platform (payments/erased-balance.ts).
 */
@Injectable()
export class PayoutsProcessor implements JobProcessor<{ payoutId?: string; refundId?: string }> {
  readonly queue = 'payouts' as const;
  private readonly logger = new Logger(PayoutsProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly redis: RedisService,
    @Optional() private readonly metrics?: MetricsService,
    @Optional() private readonly notifications?: NotificationsService,
    // F-16 (payout e-mails) and MR-7 (refund failures): the creator's and the payer's money e-mails.
    @Optional() private readonly email?: EmailService,
  ) {}

  async process(data: { payoutId?: string; refundId?: string }, job: Job): Promise<void> {
    if (job?.name === PAYOUT_RUN_JOB) return this.runScheduled();
    if (job?.name === MONEY_REDRIVE_JOB) return this.redrive();
    if (job?.name === ERASED_BALANCE_FORFEIT_JOB) {
      const moved = await forfeitErasedBalances(this.prisma);
      if (moved) this.logger.log(`erased-balance-forfeit: balances=${moved}`); // a count only (RGPD)
      return;
    }
    if (job?.name === RECONCILE_JOB) {
      await reconcile(this.prisma, this.provider, this.metrics, new Date(), { queue: this.queues, redis: this.redis });
      return;
    }
    if (job?.name === PAYOUT_JOB && data.payoutId) return this.pay(data.payoutId);
    if (job?.name === REFUND_JOB && data.refundId) {
      const outcome = await executeRefund({ prisma: this.prisma, provider: this.provider, redis: this.redis }, data.refundId);
      if (outcome === 'succeeded' || outcome === 'failed') this.metrics?.incPayment(`refund_${outcome}`);
      // The payer was promised this money: told it did not go through (fix round 1).
      if (outcome === 'failed' && this.notifications && this.email) await tellRefundFailed({ prisma: this.prisma, notifications: this.notifications, email: this.email }, data.refundId);
    }
  }

  private async pay(payoutId: string): Promise<void> {
    const key = `payout:${payoutId}`;
    const token = randomUUID();
    // Taken (another worker is on it, or Redis is down): fail, the retry finds it paid or free.
    if (!(await this.redis.setNx(key, token, PAYOUT_MUTEX_S))) throw new Error(`payout ${payoutId} is being paid elsewhere`);
    try {
      const p = await this.prisma.payout.findUnique({ where: { id: payoutId } });
      if (!p || p.status !== 'processing') return; // paid, failed, or parked by a freeze already
      // AD-12: frozen since it was made: parked (« held »), never transferred; lifting the freeze queues it again. One
      // guarded update: if no freeze matches by then (an unfreeze won), the transfer goes on.
      const { count: parked } = await this.prisma.payout.updateMany({
        where: { id: p.id, status: 'processing', creator: { payoutFreeze: { isNot: null } } },
        data: { status: 'held' },
      });
      if (parked) {
        this.logger.warn(`payout ${p.id} parked: its creator's payouts are frozen`);
        return;
      }
      let ref: string;
      try {
        ({ ref } = await this.provider.payOut({ payoutId: p.id, accountRef: p.destinationRef, amountCents: p.netCents }));
      } catch (e) {
        if (!(e instanceof PayoutRejectedError)) throw e; // the provider may be down: retried
        const failed = await failPayout(this.prisma, p.id);
        this.metrics?.incPayment('payout_failed');
        this.logger.warn(`payout ${p.id} refused for good, its shares are back in the balance: ${e.message}`);
        if (failed) {
          const notice = `Le versement de ${euros(p.netCents)} n'a pas pu être effectué : la somme est de retour dans votre solde. Vérifiez vos coordonnées de versement dans Revenus, onglet Versements.`;
          await this.mail(p.id, () => this.email?.sendToAccount('payout_failed', p.creatorId, { notice, url: this.payoutsUrl() }, { idempotencyKey: `payout-failed-${p.id}` }));
        }
        return;
      }
      const { count } = await this.prisma.payout.updateMany({ where: { id: p.id, status: 'processing' }, data: { status: 'paid', paidAt: new Date(), providerRef: ref } });
      this.metrics?.incPayment('payout_paid');
      if (count) await this.mail(p.id, () => this.email?.sendToAccount('payout_sent', p.creatorId, { amount: euros(p.netCents), url: this.payoutsUrl() }, { idempotencyKey: `payout-sent-${p.id}` }));
    } finally {
      await this.redis.delIfEquals(key, token);
    }
  }

  private payoutsUrl(): string {
    return `${webOrigin()}/revenus/versements`;
  }

  /** F-16: best-effort, the money state is written (the payout row is the record). Ids only in the log. */
  private async mail(payoutId: string, send: () => Promise<void> | undefined): Promise<void> {
    try {
      await send();
    } catch (e) {
      this.logger.error(`payout ${payoutId} e-mail failed: ${(e as Error).message}`);
    }
  }

  private async runScheduled(): Promise<void> {
    const made = await runScheduledPayouts(this.prisma, this.queues);
    if (made) this.logger.log(`payout-run: payouts=${made}`);
  }


  private async redrive(): Promise<void> {
    const { events, payouts, refunds } = await redriveMoney(this.prisma, this.queues);
    // Ids only (RGPD). Anything here means a job was lost or dead-lettered: worth a look.
    if (events || payouts || refunds) this.logger.warn(`money-redrive: events=${events} payouts=${payouts} refunds=${refunds}`);
  }

}
