import type { Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { QueueService } from '../queue/queue.service';
import type { EmailService } from '../email/email.service';

/** MR-4: a subscription still charging (the set a closed page stops). */
export const LIVE_SUBSCRIPTION = ['active', 'past_due'];
/** The provider cancel, run by the account-erasure queue: now, not at the period end (account-erasure.processor.ts). */
export const SUBSCRIPTION_CANCEL_JOB = 'subscription-cancel';
/** An open checkout expired at the provider, by the same queue (account-erasure.processor.ts expireCheckout). */
export const CHECKOUT_EXPIRE_JOB = 'checkout-expire';
// ponytail: ~4 h of exponential retries, then the dead-letter queue (kept for inspection).
const RETRY = { attempts: 10, backoffMs: 30_000 };

export const SUPPORT_SELECT = {
  id: true,
  providerRef: true,
  supporterId: true,
  tier: { select: { priceCents: true } },
  supporter: { select: { email: true, displayName: true, deletedAt: true } },
} as const;

export type LiveSupport = {
  id: string;
  providerRef: string | null;
  supporterId: string;
  tier: { priceCents: number };
  supporter: { email: string; displayName: string; deletedAt: Date | null };
};

type SubscriptionDb = Pick<Prisma.TransactionClient, 'subscription'>;
type BulkJob = { name: string; data: unknown; opts: { idempotencyKey: string; attempts: number; backoffMs: number } };

/**
 * MR-7 carry: a work whose support page closes (a removed collection, CS-16 a deleted project) stops its supporters'
 * subscriptions. Shared by both, so they stop the same way:
 *  1. `liveSupports`: the subscriptions still charging;
 *  2. `queueSupportCancels`: every provider cancel in ONE bulk call (all or none: a queue outage fails the caller
 *     before its change commits), now rather than at the period end, idempotent per subscription (`<key>-cancel-<id>`)
 *     so a retried job never cancels twice;
 *  3. `cancelSupportRows`: the rows marked cancelled in the caller's transaction (the paid period runs on, nothing is
 *     refunded, the earnings and receipts stay as they are);
 *  4. `tellSupporters`: each supporter told once, after the commit.
 */
export function liveSupports(db: SubscriptionDb, workId: string): Promise<LiveSupport[]> {
  return db.subscription.findMany({ where: { scope: 'project', scopeId: workId, status: { in: LIVE_SUBSCRIPTION } }, select: SUPPORT_SELECT });
}

export function supportCancelJobs(subs: LiveSupport[], key: string): BulkJob[] {
  return subs
    .filter((sub) => sub.providerRef)
    .map((sub) => ({ name: SUBSCRIPTION_CANCEL_JOB, data: { providerRef: sub.providerRef }, opts: { idempotencyKey: `${key}-cancel-${sub.id}`, ...RETRY } }));
}

export function queueSupportCancels(queue: Pick<QueueService, 'enqueueBulk'>, subs: LiveSupport[], key: string): Promise<void> {
  return queue.enqueueBulk('account-erasure', supportCancelJobs(subs, key));
}

/** The work's open checkouts (a subscription or a gift not paid yet), for the erasure's expire job. */
export async function openCheckouts(db: Pick<Prisma.TransactionClient, 'subscription' | 'donation'>, workId: string) {
  const where = { scope: 'project', scopeId: workId, status: 'pending', checkoutRef: { not: null } };
  const select = { id: true, checkoutRef: true } as const;
  return { subscriptions: await db.subscription.findMany({ where, select }), donations: await db.donation.findMany({ where, select }) };
}

/** The erasure's expire job for one checkout, keyed by its row (`<key>-expire-<id>`) so a retry never doubles it. */
export function checkoutExpireJob(rowId: string, data: { sessionId: string; subscriptionId?: string; reason?: 'project_deleted' }, key: string): BulkJob {
  return { name: CHECKOUT_EXPIRE_JOB, data, opts: { idempotencyKey: `${key}-expire-${rowId}`, ...RETRY } };
}

/** Not awaited here: a batch `$transaction([...])` takes it as is, an interactive one awaits it. */
export function cancelSupportRows(db: SubscriptionDb, subs: LiveSupport[]) {
  return db.subscription.updateMany({ where: { id: { in: subs.map((s) => s.id) }, status: { in: LIVE_SUBSCRIPTION } }, data: { status: 'cancelled', cancelledAt: new Date() } });
}

/**
 * Each supporter is told, in-app and by the mandatory e-mail (the erasure's « page closed » notice), once (keyed by the
 * subscription), best-effort: the change is done. An erased one is not.
 */
export async function tellSupporters(
  deps: { queue: Pick<QueueService, 'enqueue'>; email: Pick<EmailService, 'send'>; logger: Pick<Logger, 'warn'> },
  title: string,
  subs: LiveSupport[],
  key: string,
): Promise<void> {
  for (const sub of subs.filter((s) => !s.supporter.deletedAt)) {
    const euros = (sub.tier.priceCents / 100).toLocaleString('fr-FR', { minimumFractionDigits: sub.tier.priceCents % 100 ? 2 : 0 });
    const notice = `La page de soutien de « ${title} » a fermé : votre abonnement de ${euros} € par mois est arrêté, aucun autre prélèvement ne sera effectué.`;
    try {
      await deps.queue.enqueue('notifications-fanout', 'support', { recipientId: sub.supporterId, type: 'support', refId: sub.id, message: notice }, { idempotencyKey: `${key}-notice-${sub.id}` });
      await deps.email.send('support_page_closed', sub.supporter.email, { displayName: sub.supporter.displayName, notice }, { idempotencyKey: `${key}-notice-mail-${sub.id}` });
    } catch {
      deps.logger.warn(`subscription ${sub.id}: the « page closed » notice was not queued`);
    }
  }
}
