import type { Job } from 'bullmq';
import { StripeEventsProcessor } from './stripe-events.processor';
import type { PrismaService } from '../../prisma/prisma.service';
import type { NotificationsService } from '../../notifications/notifications.service';

/** A provider `invoice.paid` event for our subscription `sub-1` (the shape Stripe and the fake both send). */
function invoicePaid(overrides: { eventId?: string; invoiceId?: string; amount?: number } = {}) {
  return {
    id: overrides.eventId ?? 'evt_1',
    type: 'invoice.paid',
    created: 1_765_000_000,
    data: {
      object: {
        id: overrides.invoiceId ?? 'in_1',
        amount_paid: overrides.amount ?? 1200,
        currency: 'eur',
        parent: { subscription_details: { subscription: 'sub_stripe_1', metadata: { subscriptionId: 'sub-1' } } },
        lines: { data: [{ period: { end: 1_767_600_000 } }] },
      },
    },
  };
}

const SUB = {
  id: 'sub-1',
  supporterId: 'acc-fan',
  scope: 'project',
  scopeId: 'work-1',
  tierId: 'tier-1',
  status: 'pending',
  startedAt: null,
  supporter: { displayName: 'Théo Lambert' },
  tier: { name: 'Mécène' },
};

function makeDb(payload: unknown) {
  const tx = {
    paymentEvent: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ payload }),
    },
    subscription: {
      findUnique: jest.fn().mockResolvedValue(SUB),
      update: jest.fn().mockResolvedValue({}),
    },
    earning: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'earn-1' }),
    },
    workCreator: {
      // CURRENT members holding a share: the split in force right now.
      findMany: jest.fn().mockResolvedValue([
        { accountId: 'acc-a', sharePct: 60 },
        { accountId: 'acc-b', sharePct: 40 },
      ]),
    },
    revenueSplit: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: `split-v${data.version}`, ...data })),
    },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    work: { findUnique: jest.fn().mockResolvedValue({ slug: 'lames-de-brume', title: 'Lames de Brume', project: { ownerId: 'acc-a' } }) },
    account: { findFirst: jest.fn() },
  };
  return { tx, prisma };
}

describe('StripeEventsProcessor', () => {
  let notifications: { create: jest.Mock };

  beforeEach(() => {
    notifications = { create: jest.fn().mockResolvedValue({}) };
  });

  const run = (prisma: unknown, eventId = 'evt_1') =>
    new StripeEventsProcessor(prisma as PrismaService, notifications as unknown as NotificationsService).process(
      { eventId },
      {} as Job,
    );

  it('targets the stripe-events queue', () => {
    const { prisma } = makeDb(invoicePaid());
    expect(new StripeEventsProcessor(prisma as never, notifications as never).queue).toBe('stripe-events');
  });

  it('claims the event inside the transaction (processedAt null → now) before any money write', async () => {
    const { tx, prisma } = makeDb(invoicePaid());
    await run(prisma);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.paymentEvent.updateMany).toHaveBeenCalledWith({
      where: { eventId: 'evt_1', processedAt: null },
      data: { processedAt: expect.any(Date) },
    });
  });

  it('records one earning for the paid invoice, keyed on the invoice id, against the split version in force', async () => {
    const { tx, prisma } = makeDb(invoicePaid());
    await run(prisma);

    // No version yet → version 1 is appended from the CURRENT members' shares.
    expect(tx.workCreator.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workId: 'work-1', retiredAt: null, sharePct: { gt: 0 } } }),
    );
    expect(tx.revenueSplit.create).toHaveBeenCalledWith({
      data: {
        scope: 'project',
        scopeId: 'work-1',
        version: 1,
        shares: [
          { accountId: 'acc-a', pct: 60 },
          { accountId: 'acc-b', pct: 40 },
        ],
      },
    });
    expect(tx.earning.create).toHaveBeenCalledWith({
      data: {
        kind: 'subscription',
        scope: 'project',
        scopeId: 'work-1',
        amountCents: 1200,
        currency: 'eur',
        earnedAt: new Date(1_765_000_000 * 1000),
        providerRef: 'in_1',
        subscriptionId: 'sub-1',
        splitId: 'split-v1',
      },
    });
  });

  it('activates the subscription with the provider ref and the paid period end', async () => {
    const { tx, prisma } = makeDb(invoicePaid());
    await run(prisma);
    expect(tx.subscription.update).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: {
        status: 'active',
        providerRef: 'sub_stripe_1',
        startedAt: new Date(1_765_000_000 * 1000),
        currentPeriodEnd: new Date(1_767_600_000 * 1000),
      },
    });
  });

  it('reuses the latest split version when the shares have not moved (JSONB key order notwithstanding)', async () => {
    const { tx, prisma } = makeDb(invoicePaid());
    // JSONB hands keys back reordered ({ pct, accountId }) — the comparison must be by value.
    tx.revenueSplit.findFirst.mockResolvedValue({
      id: 'split-v3',
      version: 3,
      shares: [
        { pct: 60, accountId: 'acc-a' },
        { pct: 40, accountId: 'acc-b' },
      ],
    });
    await run(prisma);
    expect(tx.revenueSplit.create).not.toHaveBeenCalled();
    expect(tx.earning.create).toHaveBeenCalledWith({ data: expect.objectContaining({ splitId: 'split-v3' }) });
  });

  it('appends a new version when the shares changed: the earning never re-reads an older split', async () => {
    const { tx, prisma } = makeDb(invoicePaid());
    tx.revenueSplit.findFirst.mockResolvedValue({
      id: 'split-v1',
      version: 1,
      shares: [{ accountId: 'acc-a', pct: 100 }],
    });
    await run(prisma);
    expect(tx.revenueSplit.create).toHaveBeenCalledWith({ data: expect.objectContaining({ version: 2 }) });
    expect(tx.earning.create).toHaveBeenCalledWith({ data: expect.objectContaining({ splitId: 'split-v2' }) });
  });

  it('a profile earning is the profile owner\'s alone (100 %)', async () => {
    const { tx, prisma } = makeDb(invoicePaid());
    tx.subscription.findUnique.mockResolvedValue({ ...SUB, scope: 'profile', scopeId: 'acc-yuki' });
    prisma.account.findFirst.mockResolvedValue({ displayName: 'Yuki Moreau', profileSlug: 'yuki-moreau' });
    await run(prisma);
    expect(tx.workCreator.findMany).not.toHaveBeenCalled();
    expect(tx.revenueSplit.create).toHaveBeenCalledWith({
      data: { scope: 'profile', scopeId: 'acc-yuki', version: 1, shares: [{ accountId: 'acc-yuki', pct: 100 }] },
    });
  });

  it('refuses to guess: a project split that does not total 100 % fails the job (retry, then dead-letter)', async () => {
    const { tx, prisma } = makeDb(invoicePaid());
    tx.workCreator.findMany.mockResolvedValue([{ accountId: 'acc-a', sharePct: 50 }]);
    await expect(run(prisma)).rejects.toThrow(/100/);
    expect(tx.earning.create).not.toHaveBeenCalled();
  });

  it('IDEMPOTENT: a duplicate delivery of an already-applied event writes nothing', async () => {
    const { tx, prisma } = makeDb(invoicePaid());
    tx.paymentEvent.updateMany.mockResolvedValue({ count: 0 }); // processedAt already set
    await run(prisma);
    expect(tx.earning.create).not.toHaveBeenCalled();
    expect(tx.subscription.update).not.toHaveBeenCalled();
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('IDEMPOTENT: the same invoice re-sent under another event id is not counted twice', async () => {
    const { tx, prisma } = makeDb(invoicePaid({ eventId: 'evt_2' }));
    tx.earning.findUnique.mockResolvedValue({ id: 'earn-1' }); // in_1 already in the ledger
    await run(prisma, 'evt_2');
    expect(tx.earning.findUnique).toHaveBeenCalledWith({ where: { providerRef: 'in_1' }, select: { id: true } });
    expect(tx.earning.create).not.toHaveBeenCalled();
  });

  it('notifies the scope owner on the FIRST activation only, after the transaction', async () => {
    const { prisma } = makeDb(invoicePaid());
    await run(prisma);
    expect(notifications.create).toHaveBeenCalledWith({
      recipientId: 'acc-a',
      type: 'support',
      sourceUserId: 'acc-fan',
      message: 'Théo Lambert soutient « Lames de Brume » (palier Mécène)',
    });

    notifications.create.mockClear();
    const renewal = makeDb(invoicePaid({ eventId: 'evt_3', invoiceId: 'in_3' }));
    renewal.tx.subscription.findUnique.mockResolvedValue({ ...SUB, status: 'active', startedAt: new Date('2026-11-01') });
    await run(renewal.prisma, 'evt_3');
    expect(notifications.create).not.toHaveBeenCalled();
    // A renewal keeps the original start date.
    expect(renewal.tx.subscription.update).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: expect.objectContaining({ startedAt: new Date('2026-11-01') }),
    });
  });

  it('a notification failure never fails the (already committed) money job', async () => {
    const { prisma } = makeDb(invoicePaid());
    notifications.create.mockRejectedValue(new Error('db down'));
    await expect(run(prisma)).resolves.toBeUndefined();
  });

  it('marks an event it does not handle (or for a subscription it does not know) as processed, writing nothing', async () => {
    const other = makeDb({ id: 'evt_9', type: 'customer.created', created: 1, data: { object: {} } });
    await run(other.prisma, 'evt_9');
    expect(other.tx.paymentEvent.updateMany).toHaveBeenCalled();
    expect(other.tx.earning.create).not.toHaveBeenCalled();

    const foreign = makeDb(invoicePaid());
    foreign.tx.subscription.findUnique.mockResolvedValue(null);
    await run(foreign.prisma);
    expect(foreign.tx.earning.create).not.toHaveBeenCalled();
  });
});
