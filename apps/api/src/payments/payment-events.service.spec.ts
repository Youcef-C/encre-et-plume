import { BadRequestException } from '@nestjs/common';
import { PaymentEventsService } from './payment-events.service';

const EVENT = { id: 'evt_1', type: 'invoice.paid', created: 1, data: { object: {} } };

function makeDeps() {
  const prisma = {
    paymentEvent: {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUnique: jest.fn().mockResolvedValue({ processedAt: null }),
    },
  };
  const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
  const provider = { verifyEvent: jest.fn().mockReturnValue(EVENT) };
  return { prisma, queue, provider, service: new PaymentEventsService(prisma as never, queue as never, provider as never) };
}

describe('PaymentEventsService.ingest (the webhook path)', () => {
  it('verifies the signature over the RAW body', async () => {
    const { service, provider } = makeDeps();
    const raw = Buffer.from(JSON.stringify(EVENT));
    await service.ingest(raw, 't=1,v1=abc');
    expect(provider.verifyEvent).toHaveBeenCalledWith(raw, 't=1,v1=abc');
  });

  it('a bad signature is a 400 and nothing is stored or enqueued', async () => {
    const { service, provider, prisma, queue } = makeDeps();
    provider.verifyEvent.mockImplementation(() => {
      throw new Error('No signatures found matching the expected signature for payload');
    });
    await expect(service.ingest(Buffer.from('{}'), 'forged')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.paymentEvent.createMany).not.toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('a missing raw body is a 400 too', async () => {
    const { service } = makeDeps();
    await expect(service.ingest(undefined, 't=1,v1=abc')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('stores the raw event deduped on its id, then enqueues it keyed on that id', async () => {
    const { service, prisma, queue } = makeDeps();
    await service.ingest(Buffer.from('{}'), 'sig');
    expect(prisma.paymentEvent.createMany).toHaveBeenCalledWith({
      data: [{ eventId: 'evt_1', type: 'invoice.paid', payload: EVENT }],
      skipDuplicates: true,
    });
    expect(queue.enqueue).toHaveBeenCalledWith(
      'stripe-events',
      'invoice.paid',
      { eventId: 'evt_1' },
      { idempotencyKey: 'evt_1', attempts: 5, backoffMs: 2000 },
    );
  });

  it('RGPD: customer contact data is dropped before the event is stored; the money fields stay', async () => {
    const { service, prisma, provider } = makeDeps();
    provider.verifyEvent.mockReturnValue({
      id: 'evt_2',
      type: 'invoice.paid',
      created: 1,
      data: {
        object: {
          id: 'in_2',
          amount_paid: 1200,
          customer: 'cus_1',
          customer_email: 'fan@example.com',
          customer_name: 'Théo Lambert',
          customer_address: { city: 'Lyon' },
          customer_phone: '+33600000000',
          customer_shipping: { name: 'Théo' },
          parent: { subscription_details: { subscription: 'sub_1', metadata: { subscriptionId: 's1', tierId: 't1' } } },
        },
      },
    });
    await service.ingest(Buffer.from('{}'), 'sig');
    const stored = prisma.paymentEvent.createMany.mock.calls[0][0].data[0].payload;
    expect(JSON.stringify(stored)).not.toMatch(/fan@example\.com|Théo|Lyon|\+336/);
    expect(stored.data.object).toEqual({
      id: 'in_2',
      amount_paid: 1200,
      customer: 'cus_1',
      parent: { subscription_details: { subscription: 'sub_1', metadata: { subscriptionId: 's1', tierId: 't1' } } },
    });
  });

  it('a redelivery of a stored-but-unapplied event is enqueued again (the first enqueue may have failed)', async () => {
    const { service, prisma, queue } = makeDeps();
    prisma.paymentEvent.createMany.mockResolvedValue({ count: 0 }); // duplicate
    await service.ingest(Buffer.from('{}'), 'sig');
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
  });

  it('a redelivery of an already-applied event is acknowledged without enqueueing', async () => {
    const { service, prisma, queue } = makeDeps();
    prisma.paymentEvent.createMany.mockResolvedValue({ count: 0 });
    prisma.paymentEvent.findUnique.mockResolvedValue({ processedAt: new Date() });
    await service.ingest(Buffer.from('{}'), 'sig');
    expect(queue.enqueue).not.toHaveBeenCalled();
  });
});

describe('MR-6 fix round 1: a payout account event keeps only what the ledger reads', () => {
  it('account.* / person.* / capability.*: id, type, created, account and the object\'s id, payouts_enabled, charges_enabled', async () => {
    const { service, prisma, provider } = makeDeps();
    provider.verifyEvent.mockReturnValue({
      id: 'evt_acct',
      type: 'account.updated',
      created: 1_767_600_000,
      account: 'acct_1',
      data: {
        object: {
          id: 'acct_1',
          object: 'account',
          payouts_enabled: true,
          charges_enabled: false,
          individual: { first_name: 'Yuki', last_name: 'Moreau', dob: { day: 1, month: 5, year: 1990 }, address: { city: 'Lyon' } },
          external_accounts: { data: [{ id: 'ba_1', account_holder_name: 'Yuki Moreau', last4: '0189' }] },
          tos_acceptance: { ip: '203.0.113.9', user_agent: 'Firefox', date: 1 },
          metadata: { accountId: 'acc-1' },
        },
      },
    });
    await service.ingest(Buffer.from('{}'), 'sig');
    const stored = prisma.paymentEvent.createMany.mock.calls[0][0].data[0].payload;
    expect(stored).toEqual({
      id: 'evt_acct',
      type: 'account.updated',
      created: 1_767_600_000,
      account: 'acct_1',
      data: { object: { id: 'acct_1', object: 'account', payouts_enabled: true, charges_enabled: false } },
    });
    for (const pii of ['Yuki', 'Moreau', '1990', 'Lyon', '203.0.113.9', 'Firefox', '0189']) expect(JSON.stringify(stored)).not.toContain(pii);
  });
});

describe('MR-7: a dispute event keeps only what the ledger reads (its evidence describes the payer)', () => {
  it('charge.dispute.*: the dispute\'s id, amount, currency, status, reason, payment and charge, nothing of its evidence', async () => {
    const { service, prisma, provider } = makeDeps();
    provider.verifyEvent.mockReturnValue({
      id: 'evt_dp',
      type: 'charge.dispute.created',
      created: 1_767_600_000,
      data: {
        object: {
          id: 'dp_1', object: 'dispute', amount: 1200, currency: 'eur', status: 'needs_response', reason: 'fraudulent', payment_intent: 'pi_1', charge: 'ch_1',
          evidence: { billing_address: '12 rue des Lilas, Lyon', customer_name: 'Léa Bernard', customer_purchase_ip: '203.0.113.9', uncategorized_text: 'Léa Bernard a écrit' },
        },
      },
    });
    await service.ingest(Buffer.from('{}'), 'sig');
    const stored = prisma.paymentEvent.createMany.mock.calls[0][0].data[0].payload;
    expect(stored).toEqual({
      id: 'evt_dp',
      type: 'charge.dispute.created',
      created: 1_767_600_000,
      data: { object: { id: 'dp_1', object: 'dispute', amount: 1200, currency: 'eur', status: 'needs_response', reason: 'fraudulent', payment_intent: 'pi_1', charge: 'ch_1' } },
    });
    for (const pii of ['Lilas', 'Léa', '203.0.113.9']) expect(JSON.stringify(stored)).not.toContain(pii);
  });

  it('AD-12: the evidence deadline is kept (the staff worklist shows it), nothing else of evidence_details', async () => {
    const { service, prisma, provider } = makeDeps();
    provider.verifyEvent.mockReturnValue({
      id: 'evt_dp2',
      type: 'charge.dispute.updated',
      created: 1_767_600_000,
      data: { object: { id: 'dp_1', object: 'dispute', amount: 1200, status: 'needs_response', evidence_details: { due_by: 1_768_000_000, has_evidence: false, submission_count: 0 } } },
    });
    await service.ingest(Buffer.from('{}'), 'sig');
    const stored = prisma.paymentEvent.createMany.mock.calls[0][0].data[0].payload;
    expect(stored.data.object.evidence_details).toEqual({ due_by: 1_768_000_000 });
  });
});
