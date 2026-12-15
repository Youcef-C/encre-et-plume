import { BadRequestException, ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient, Refund } from '@prisma/client';
import type { QueueService } from '../queue/queue.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { EmailService } from '../email/email.service';
import type { RedisService } from '../redis/redis.service';
import { RefundRejectedError, type PaymentProvider } from './payment-provider';

type Tx = Prisma.TransactionClient;

/** The `payouts` queue (the money queue) job that asks the provider for one refund. */
export const REFUND_JOB = 'refund';

/**
 * Why money goes back: an approved request (MR-7 → AD-12), a staff refund (AD-12), the page or work it paid for is
 * gone (F-14: nobody left to receive it), made at the provider's dashboard, or a chargeback the payer won.
 */
export type RefundCause = 'request' | 'admin' | 'closed' | 'provider' | 'dispute_lost';

/** One provider refund's calls (a lookup, a list, a create: 3 x 2 attempts x 15 s), with room. */
const REFUND_MUTEX_S = 120;
const logger = new Logger('Refunds');

/** « 5,00 € » (what the person sees). */
export const eurosLabel = (cents: number) => `${(cents / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

/**
 * MR-7: an entry that REVERSES `earningId` (a refund, a dispute hold: negative; a hold released: positive) against the
 * SAME split version, scope, kind and tier: each payee's share of it cancels its share of the original while unpaid,
 * and is deducted from that payee's next payouts once paid (payouts.ts). Never an edit of the original; never taken
 * from another member. Idempotent on `providerRef` (the provider's refund or dispute id).
 */
export async function reverseEarning(
  tx: Tx,
  earningId: string,
  e: { amountCents: number; providerRef: string; reason: 'refund' | 'refund_failed' | 'dispute' | 'dispute_release'; at: Date },
): Promise<boolean> {
  if (await tx.earning.findUnique({ where: { providerRef: e.providerRef }, select: { id: true } })) return false;
  const o = await tx.earning.findUniqueOrThrow({ where: { id: earningId } });
  await tx.earning.create({
    data: {
      kind: o.kind,
      scope: o.scope,
      scopeId: o.scopeId,
      amountCents: e.amountCents,
      currency: o.currency,
      earnedAt: e.at,
      providerRef: e.providerRef,
      subscriptionId: o.subscriptionId,
      donationId: o.donationId,
      tierId: o.tierId,
      reason: e.reason,
      splitId: o.splitId,
      reversesId: o.id,
    },
  });
  return true;
}

/**
 * Opens a refund (pending) on a payment, in the caller's transaction, capped at what is left once the settled and the
 * open refunds are counted. The payment row is locked first, so two decisions never both take the same euros.
 * `amountCents` omitted: the whole remainder. The provider is asked after commit (`enqueueRefund`).
 */
export async function openRefund(
  tx: Tx,
  paymentId: string,
  o: { amountCents?: number; reason: RefundCause; requestId?: string | null; actorId?: string | null },
): Promise<Refund> {
  await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${paymentId}::uuid FOR UPDATE`;
  const payment = await tx.payment.findUnique({ where: { id: paymentId }, select: { status: true, amountCents: true, refundedCents: true } });
  if (!payment) throw new NotFoundException('Paiement introuvable.');
  if (payment.status === 'failed') throw new ConflictException("Ce paiement n'a pas abouti : il n'y a rien à rembourser.");
  const open = await tx.refund.aggregate({ where: { paymentId, status: 'pending' }, _sum: { amountCents: true } });
  const left = payment.amountCents - payment.refundedCents - (open._sum.amountCents ?? 0);
  if (left <= 0) throw new ConflictException('Ce paiement est déjà remboursé.');
  const amountCents = o.amountCents ?? left;
  if (!Number.isInteger(amountCents) || amountCents <= 0 || amountCents > left) {
    throw new BadRequestException(`Le remboursement doit être compris entre 0,01 € et ${eurosLabel(left)}.`);
  }
  return tx.refund.create({ data: { paymentId, amountCents, reason: o.reason, requestId: o.requestId ?? null, actorId: o.actorId ?? null } });
}

/**
 * The money write of a refund the provider made, in the caller's transaction, once: claims it (pending → succeeded,
 * the idempotency key) with its credit note's number (fix round 1: a refund never edits the receipt, it has its own
 * document), adds it to the payment (refunded / partially refunded) and reverses the earning by the amount (a lost
 * dispute's money was already held by its hold entry: nothing more to reverse).
 */
export async function settleRefund(tx: Tx, refundId: string, providerRef: string, at: Date): Promise<boolean> {
  // The claim: the row locked, still pending. Its credit note's number is taken only then (gap-free: a rollback gives it
  // back, and a refund already settled takes none).
  const [row] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM "Refund" WHERE id = ${refundId}::uuid FOR UPDATE`;
  if (row?.status !== 'pending') return false;
  const [{ value }] = await tx.$queryRaw<{ value: number }[]>`UPDATE "ReceiptCounter" SET value = value + 1 WHERE id = 2 RETURNING value`;
  await tx.refund.update({ where: { id: refundId }, data: { status: 'succeeded', providerRef, settledAt: at, creditNoteNumber: value } });
  const r = await tx.refund.findUniqueOrThrow({ where: { id: refundId }, select: { amountCents: true, reason: true, paymentId: true, payment: { select: { earningId: true } } } });
  await tx.$executeRaw`
    UPDATE "Payment" SET
      "refundedCents" = LEAST("amountCents", "refundedCents" + ${r.amountCents}),
      "status" = CASE WHEN "refundedCents" + ${r.amountCents} >= "amountCents" THEN 'refunded' ELSE 'partially_refunded' END
    WHERE id = ${r.paymentId}::uuid`;
  if (r.reason !== 'dispute_lost' && r.payment.earningId) {
    await reverseEarning(tx, r.payment.earningId, { amountCents: -r.amountCents, providerRef, reason: 'refund', at });
  }
  return true;
}

/**
 * MR-7 fix round 1: a refund the provider reports failed AFTER it succeeded (a bank sent it back) is undone, once: the
 * refund is failed (its credit note stays issued: a numbered document is never withdrawn), the payment owed again, and
 * the earning reversed back (an entry of its own, so each payee's share returns). Returns whether it undid anything.
 */
export async function unsettleRefund(tx: Tx, refundId: string, code: string, at: Date): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM "Refund" WHERE id = ${refundId}::uuid FOR UPDATE`;
  if (row?.status !== 'succeeded') return false;
  const r = await tx.refund.update({
    where: { id: refundId },
    data: { status: 'failed', failureCode: code.slice(0, 60) },
    select: { amountCents: true, reason: true, paymentId: true, providerRef: true, payment: { select: { earningId: true } } },
  });
  await tx.$executeRaw`
    UPDATE "Payment" SET
      "refundedCents" = GREATEST(0, "refundedCents" - ${r.amountCents}),
      "status" = CASE WHEN "refundedCents" - ${r.amountCents} <= 0 THEN 'paid' ELSE 'partially_refunded' END
    WHERE id = ${r.paymentId}::uuid`;
  if (r.reason !== 'dispute_lost' && r.payment.earningId && r.providerRef) {
    await reverseEarning(tx, r.payment.earningId, { amountCents: r.amountCents, providerRef: `${r.providerRef}_failed`, reason: 'refund_failed', at });
  }
  return true;
}

/** The provider will not refund it (already refunded, a disputed charge, nothing to refund): failed, for a human (AD-12). */
export async function failRefund(db: Pick<PrismaClient, 'refund'>, refundId: string, code: string): Promise<void> {
  await db.refund.updateMany({ where: { id: refundId, status: 'pending' }, data: { status: 'failed', failureCode: code.slice(0, 60) } });
}

/** Queued after the commit that opened it; a re-drive passes its count for a FRESH key (a dead-lettered id stays taken). */
export function enqueueRefund(queue: Pick<QueueService, 'enqueue'>, refundId: string, redrive?: number): Promise<void> {
  const idempotencyKey = redrive === undefined ? `refund-${refundId}` : `refund-${refundId}-redrive-${redrive}`;
  return queue.enqueue('payouts', REFUND_JOB, { refundId }, { idempotencyKey, attempts: 8, backoffMs: 30_000 });
}

/**
 * The `refund` job. A Redis mutex (not a database transaction) spans the provider calls; the provider refunds once
 * per refund id (its idempotency key, and the refund found again by its metadata on a retry). Then ONE transaction
 * settles it (settleRefund); a refund the provider leaves pending (a bank transfer method) is settled by its
 * `refund.updated` event. Refused for good → failed. A `closed` refund also stops the subscription at the provider
 * (idempotent), so a lost cancel is redone with the refund. Any other error is retried.
 */
export async function executeRefund(
  deps: { prisma: Pick<PrismaClient, 'refund' | 'payment' | 'subscription' | '$transaction'>; provider: Pick<PaymentProvider, 'refund' | 'cancelSubscription'>; redis: Pick<RedisService, 'setNx' | 'delIfEquals'> },
  refundId: string,
): Promise<'succeeded' | 'pending' | 'failed' | 'skipped'> {
  const { prisma, provider, redis } = deps;
  const key = `refund:${refundId}`;
  const token = randomUUID();
  if (!(await redis.setNx(key, token, REFUND_MUTEX_S))) throw new Error(`refund ${refundId} is being made elsewhere`);
  try {
    const r = await prisma.refund.findUnique({
      where: { id: refundId },
      include: { payment: { select: { kind: true, refId: true, providerRef: true, paymentIntentRef: true } } },
    });
    if (!r || r.status !== 'pending') return 'skipped';
    if (r.reason === 'closed' && r.payment.kind === 'subscription') {
      const sub = await prisma.subscription.findUnique({ where: { id: r.payment.refId }, select: { providerRef: true } });
      if (sub?.providerRef) await provider.cancelSubscription(sub.providerRef, { atPeriodEnd: false });
    }
    let out;
    try {
      out = await provider.refund({ refundId: r.id, paymentRef: r.payment.providerRef, paymentIntentRef: r.payment.paymentIntentRef, amountCents: r.amountCents });
    } catch (e) {
      if (!(e instanceof RefundRejectedError)) throw e;
      await failRefund(prisma, r.id, e.code);
      logger.warn(`refund ${r.id} refused by the provider (${e.code}): for the staff`);
      return 'failed';
    }
    if (out.paymentIntentRef && !r.payment.paymentIntentRef) {
      await prisma.payment.updateMany({ where: { id: r.paymentId, paymentIntentRef: null }, data: { paymentIntentRef: out.paymentIntentRef } });
    }
    if (out.status === 'failed') {
      await failRefund(prisma, r.id, 'provider_failed');
      return 'failed';
    }
    if (out.status === 'pending') {
      await prisma.refund.updateMany({ where: { id: r.id, status: 'pending' }, data: { providerRef: out.ref } });
      return 'pending';
    }
    await prisma.$transaction((tx) => settleRefund(tx, r.id, out.ref, new Date()));
    return 'succeeded';
  } finally {
    await redis.delIfEquals(key, token);
  }
}

/**
 * MR-7 fix round 1: a refund the payer was promised (an approved request, a staff refund, a closed page's) did not go
 * through: the payer is told, in-app and by e-mail, best-effort (the failed refund is the staff's to handle in AD-12).
 */
export async function tellRefundFailed(
  deps: { prisma: Pick<PrismaClient, 'refund'>; notifications: Pick<NotificationsService, 'create'>; email: Pick<EmailService, 'send'> },
  refundId: string,
): Promise<void> {
  try {
    const r = await deps.prisma.refund.findUnique({
      where: { id: refundId },
      select: { reason: true, amountCents: true, payment: { select: { id: true, payerId: true, paidAt: true, createdAt: true, payer: { select: { email: true, displayName: true, deletedAt: true } } } } },
    });
    if (!r || !['request', 'admin', 'closed'].includes(r.reason) || r.payment.payer.deletedAt) return;
    const when = (r.payment.paidAt ?? r.payment.createdAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Paris' });
    const notice = `Le remboursement de ${eurosLabel(r.amountCents)} de votre paiement du ${when} n'a pas pu être effectué : l'équipe Encre & Plume reprend contact avec vous.`;
    await deps.notifications.create({ recipientId: r.payment.payerId, type: 'payment', refId: r.payment.id, message: notice });
    await deps.email.send('refund_update', r.payment.payer.email, { displayName: r.payment.payer.displayName, notice }, { idempotencyKey: `refund-failed-${refundId}` });
  } catch (e) {
    logger.error(`refund ${refundId}: the failure notice was not sent: ${(e as Error).message}`);
  }
}
