import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { StripeEventJob } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { PAYMENT_PROVIDER, type PaymentProvider, type ProviderEvent } from './payment-provider';

/**
 * RGPD: we keep of a provider event what the money path reads. Personal fields (the invoice's
 * customer_email / customer_name / customer_address / customer_phone / customer_shipping /
 * customer_tax_ids, any billing or shipping details, e-mails, phones, names, addresses) are dropped
 * before storage; the signature was already checked on the raw bytes. The provider keeps the full
 * record, reachable through the ids we do store.
 */
const PERSONAL_KEY = /^(customer_.+|billing_details|shipping|shipping_details|shipping_address|receipt_email|email|phone|name|address)$/;
export const withoutPersonalData = <T>(event: T): T =>
  JSON.parse(JSON.stringify(event, (key, value: unknown) => (PERSONAL_KEY.test(key) ? undefined : value))) as T;

/**
 * MR-6: a payout account's own events (Connect: account.*, person.*, capability.*) describe its holder (names, birth
 * date, address, ID numbers, the terms acceptance IP and browser, the bank account holder): a denylist would miss
 * some. Only what the ledger reads is kept (an allowlist); the same shape is applied to rows stored before (migration
 * 20261218200000).
 */
const ACCOUNT_EVENT = /^(account|person|capability)\./;
const pick = <T extends Record<string, unknown>>(x: T) => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined));
export function storedEvent(event: ProviderEvent): unknown {
  const o = event.data.object;
  // MR-7: a chargeback's evidence describes the payer (name, addresses, IP, free text): an allowlist too.
  if (event.type.startsWith('charge.dispute.')) {
    const keep = ['id', 'object', 'amount', 'currency', 'status', 'reason', 'payment_intent', 'charge'] as const;
    // AD-12: the evidence deadline only (the rest of evidence_details is the provider's bookkeeping).
    const dueBy = (o['evidence_details'] as { due_by?: number } | null | undefined)?.due_by;
    const kept = pick({ ...Object.fromEntries(keep.map((k) => [k, o[k]])), evidence_details: dueBy ? { due_by: dueBy } : undefined });
    return { id: event.id, type: event.type, created: event.created, data: { object: kept } };
  }
  if (!ACCOUNT_EVENT.test(event.type)) return withoutPersonalData(event);
  return pick({
    id: event.id,
    type: event.type,
    created: event.created,
    account: (event as { account?: string }).account,
    data: { object: pick({ id: o['id'], object: o['object'], payouts_enabled: o['payouts_enabled'], charges_enabled: o['charges_enabled'] }) },
  });
}

/**
 * The webhook path, shared by POST /webhooks/stripe and the simulated checkout: verify the signature,
 * persist the raw event deduped on its id, enqueue — and nothing else, so the provider gets its 2xx fast.
 * The money write is the `stripe-events` worker's job.
 */
@Injectable()
export class PaymentEventsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  async ingest(rawBody: Buffer | undefined, signature: string | undefined): Promise<void> {
    let event: ProviderEvent;
    try {
      if (!rawBody) throw new Error('no raw body');
      event = this.provider.verifyEvent(rawBody, signature);
    } catch {
      throw new BadRequestException('Signature de paiement invalide.');
    }

    // createMany + skipDuplicates = INSERT … ON CONFLICT DO NOTHING: race-safe against a concurrent redelivery.
    await this.prisma.paymentEvent.createMany({
      data: [{ eventId: event.id, type: event.type, payload: storedEvent(event) as Prisma.InputJsonValue }],
      skipDuplicates: true,
    });
    const stored = await this.prisma.paymentEvent.findUnique({ where: { eventId: event.id }, select: { processedAt: true } });
    if (stored?.processedAt) return; // already applied: acknowledge only

    // Re-enqueued on every unapplied delivery: a first enqueue may have failed after the insert. The job
    // id dedupes in Redis; the worker's claim on processedAt dedupes the money write.
    await this.queue.enqueue<StripeEventJob>('stripe-events', event.type, { eventId: event.id }, {
      idempotencyKey: event.id,
      attempts: 5,
      backoffMs: 2000,
    });
  }
}
