import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { StripeEventsProcessor } from './stripe-events.processor';
import { snapshotSplit } from '../../payments/ledger';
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
        parent: { subscription_details: { subscription: 'sub_stripe_1', metadata: { subscriptionId: 'sub-1', tierId: 'tier-3' } } },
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
  providerRef: null,
  supporter: { displayName: 'Théo Lambert' },
};

/** MR-3: the provider's paid one-off checkout for our donation `don-1` (Stripe and the fake send the same). */
function donationPaid(overrides: { eventId?: string; type?: string; paymentStatus?: string; amount?: number } = {}) {
  return {
    id: overrides.eventId ?? 'evt_d1',
    type: overrides.type ?? 'checkout.session.completed',
    created: 1_765_000_000,
    data: {
      object: {
        id: 'cs_1',
        object: 'checkout.session',
        mode: 'payment',
        payment_status: overrides.paymentStatus ?? 'paid',
        amount_total: overrides.amount ?? 2000,
        currency: 'eur',
        client_reference_id: 'don-1',
        metadata: { donationId: 'don-1' },
        payment_intent: 'pi_1',
      },
    },
  };
}

const DONATION = {
  id: 'don-1',
  donorId: 'acc-fan',
  scope: 'project',
  scopeId: 'work-1',
  amountCents: 2000,
  status: 'pending',
  donor: { displayName: 'Théo Lambert' },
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
    supportTier: { findUnique: jest.fn().mockResolvedValue({ name: 'Mécène' }) },
    donation: {
      findUnique: jest.fn().mockResolvedValue(DONATION),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    work: {
      findFirst: jest.fn().mockResolvedValue({ slug: 'lames-de-brume', title: 'Lames de Brume', audienceRating: 'Tous publics', project: { ownerId: 'acc-a' } }),
    },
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

    // No version at all yet → version 1 is appended from the CURRENT members' shares.
    expect(tx.revenueSplit.findFirst).toHaveBeenCalledWith({
      where: { scope: 'project', scopeId: 'work-1', createdAt: { lte: new Date(1_765_000_000 * 1000) } },
      orderBy: { version: 'desc' },
    });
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

  it('activates the subscription on the tier THIS checkout paid for (invoice metadata), with the paid period end', async () => {
    const { tx, prisma } = makeDb(invoicePaid());
    await run(prisma);
    expect(tx.subscription.update).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: {
        status: 'active',
        tierId: 'tier-3', // not the row's tier-1: a later checkout may have re-pointed the pending row
        providerRef: 'sub_stripe_1',
        checkoutRef: null,
        startedAt: new Date(1_765_000_000 * 1000),
        currentPeriodEnd: new Date(1_767_600_000 * 1000),
      },
    });
  });

  it('never overwrites a DIFFERENT provider subscription on an active row: records the money, leaves the row, logs ids', async () => {
    const { tx, prisma } = makeDb(invoicePaid());
    tx.subscription.findUnique.mockResolvedValue({ ...SUB, status: 'active', providerRef: 'sub_stripe_OTHER', startedAt: new Date('2026-11-01') });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await run(prisma);
    expect(tx.earning.create).toHaveBeenCalled();
    expect(tx.subscription.update).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/sub_stripe_1.*sub-1.*sub_stripe_OTHER.*evt_1.*in_1/));
    expect(notifications.create).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('ATTRIBUTED WHEN EARNED: picks the latest version created at or before the earning, not the live split', async () => {
    const { tx, prisma } = makeDb(invoicePaid());
    // v2 exists too (a revoke after the payment); the lookup is bounded by earnedAt, so v1 comes back.
    tx.revenueSplit.findFirst.mockResolvedValueOnce({ id: 'split-v1', version: 1, shares: [{ pct: 60, accountId: 'acc-a' }, { pct: 40, accountId: 'acc-b' }] });
    await run(prisma);
    expect(tx.workCreator.findMany).not.toHaveBeenCalled(); // the live split is never read
    expect(tx.revenueSplit.create).not.toHaveBeenCalled();
    expect(tx.earning.create).toHaveBeenCalledWith({ data: expect.objectContaining({ splitId: 'split-v1' }) });
  });

  it('earned before the first recorded version: the earliest one (the « before » snapshot of the first change)', async () => {
    const { tx, prisma } = makeDb(invoicePaid());
    tx.revenueSplit.findFirst
      .mockResolvedValueOnce(null) // none at or before earnedAt
      .mockResolvedValueOnce({ id: 'split-v1', version: 1, shares: [] }); // the earliest
    await run(prisma);
    expect(tx.revenueSplit.findFirst).toHaveBeenNthCalledWith(2, { where: { scope: 'project', scopeId: 'work-1' }, orderBy: { version: 'asc' } });
    expect(tx.earning.create).toHaveBeenCalledWith({ data: expect.objectContaining({ splitId: 'split-v1' }) });
  });

  it('a split snapshot REUSES the latest version when the shares have not moved (JSONB key order notwithstanding)', async () => {
    const { tx } = makeDb(invoicePaid());
    // JSONB hands keys back reordered ({ pct, accountId }): compared by value, or every CS-10 snapshot
    // (taken before AND after each change) would append a duplicate version.
    tx.revenueSplit.findFirst.mockResolvedValue({
      id: 'split-v3',
      version: 3,
      shares: [
        { pct: 60, accountId: 'acc-a' },
        { pct: 40, accountId: 'acc-b' },
      ],
    });
    await expect(snapshotSplit(tx as never, 'project', 'work-1')).resolves.toMatchObject({ id: 'split-v3' });
    expect(tx.revenueSplit.create).not.toHaveBeenCalled();
  });

  it('a split snapshot APPENDS the next version when the shares moved', async () => {
    const { tx } = makeDb(invoicePaid());
    tx.revenueSplit.findFirst.mockResolvedValue({ id: 'split-v1', version: 1, shares: [{ accountId: 'acc-a', pct: 100 }] });
    await expect(snapshotSplit(tx as never, 'project', 'work-1')).resolves.toMatchObject({ id: 'split-v2', version: 2 });
    expect(tx.revenueSplit.create).toHaveBeenCalledWith({
      data: {
        scope: 'project',
        scopeId: 'work-1',
        version: 2,
        shares: [
          { accountId: 'acc-a', pct: 60 },
          { accountId: 'acc-b', pct: 40 },
        ],
      },
    });
  });

  it('a split snapshot of a project whose shares do not total 100 % records nothing (the CS-10 change still goes through)', async () => {
    const { tx } = makeDb(invoicePaid());
    tx.workCreator.findMany.mockResolvedValue([{ accountId: 'acc-a', sharePct: 50 }]);
    await expect(snapshotSplit(tx as never, 'project', 'work-1')).resolves.toBeNull();
    expect(tx.revenueSplit.create).not.toHaveBeenCalled();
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
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await run(foreign.prisma);
    expect(foreign.tx.earning.create).not.toHaveBeenCalled();
    // Money we cannot attribute is loud, with ids only.
    expect(warn).toHaveBeenCalledWith('invoice.paid for unknown subscription sub-1: event evt_1, invoice in_1');
    warn.mockRestore();
  });

  describe('MR-3 donations (checkout.session.completed, payment mode)', () => {
    it('marks the donation paid (the claim is the second idempotency key) and records ONE donation earning against the split at earned time', async () => {
      const { tx, prisma } = makeDb(donationPaid());
      await run(prisma, 'evt_d1');
      const earnedAt = new Date(1_765_000_000 * 1000);
      expect(tx.donation.updateMany).toHaveBeenCalledWith({
        where: { id: 'don-1', status: { not: 'paid' } },
        data: { status: 'paid', paidAt: earnedAt, providerRef: 'pi_1', checkoutRef: null },
      });
      expect(tx.revenueSplit.findFirst).toHaveBeenCalledWith({
        where: { scope: 'project', scopeId: 'work-1', createdAt: { lte: earnedAt } },
        orderBy: { version: 'desc' },
      });
      expect(tx.earning.create).toHaveBeenCalledWith({
        data: {
          kind: 'donation',
          scope: 'project',
          scopeId: 'work-1',
          amountCents: 2000,
          currency: 'eur',
          earnedAt,
          providerRef: 'pi_1',
          donationId: 'don-1',
          splitId: 'split-v1',
        },
      });
      expect(tx.subscription.update).not.toHaveBeenCalled();
    });

    it('ATTRIBUTED WHEN EARNED: a donation picks the version in force at its payment time, never the live split', async () => {
      const { tx, prisma } = makeDb(donationPaid());
      tx.revenueSplit.findFirst.mockResolvedValueOnce({ id: 'split-v2', version: 2 });
      await run(prisma, 'evt_d1');
      expect(tx.workCreator.findMany).not.toHaveBeenCalled(); // the live members were never read
      expect(tx.earning.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'donation', splitId: 'split-v2' }) });
    });

    it('IDEMPOTENT: an already-paid donation (redelivery, or completed + async_payment_succeeded) writes no second earning nor notice', async () => {
      const { tx, prisma } = makeDb(donationPaid({ type: 'checkout.session.async_payment_succeeded' }));
      tx.donation.updateMany.mockResolvedValue({ count: 0 });
      await run(prisma, 'evt_d1');
      expect(tx.earning.create).not.toHaveBeenCalled();
      expect(notifications.create).not.toHaveBeenCalled();
    });

    it('a completed session not paid yet (a delayed method) writes nothing; async_payment_succeeded pays it later', async () => {
      const pending = makeDb(donationPaid({ paymentStatus: 'unpaid' }));
      await run(pending.prisma, 'evt_d1');
      expect(pending.tx.donation.updateMany).not.toHaveBeenCalled();
      expect(pending.tx.earning.create).not.toHaveBeenCalled();

      const later = makeDb(donationPaid({ type: 'checkout.session.async_payment_succeeded' }));
      await run(later.prisma, 'evt_d1');
      expect(later.tx.earning.create).toHaveBeenCalledTimes(1);
    });

    it('an expired session or a failed delayed payment marks a still-pending donation failed, no money', async () => {
      for (const type of ['checkout.session.expired', 'checkout.session.async_payment_failed']) {
        const { tx, prisma } = makeDb(donationPaid({ type, paymentStatus: 'unpaid' }));
        await run(prisma, 'evt_d1');
        expect(tx.donation.updateMany).toHaveBeenCalledWith({ where: { id: 'don-1', status: 'pending' }, data: { status: 'failed', checkoutRef: null } });
        expect(tx.earning.create).not.toHaveBeenCalled();
      }
    });

    it('a subscription-mode session (MR-1 checkouts complete too) is not a donation: ignored', async () => {
      const sub = donationPaid();
      Object.assign(sub.data.object, { mode: 'subscription', metadata: {} });
      const { tx, prisma } = makeDb(sub);
      await run(prisma, 'evt_d1');
      expect(tx.donation.findUnique).not.toHaveBeenCalled();
      expect(tx.earning.create).not.toHaveBeenCalled();
    });

    it('money for an unknown donation is acknowledged but loud (ids only)', async () => {
      const { tx, prisma } = makeDb(donationPaid());
      tx.donation.findUnique.mockResolvedValue(null);
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      await run(prisma, 'evt_d1');
      expect(tx.earning.create).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith('payment for unknown donation don-1: event evt_d1, payment pi_1');
      warn.mockRestore();
    });

    it('tells the scope owner after commit, with the amount (a profile donation says « vous »)', async () => {
      const { prisma } = makeDb(donationPaid());
      await run(prisma, 'evt_d1');
      expect(notifications.create).toHaveBeenCalledWith({
        recipientId: 'acc-a',
        type: 'donation',
        refId: 'don-1',
        sourceUserId: 'acc-fan',
        message: 'Théo Lambert a fait un don de 20 € à « Lames de Brume »',
      });

      notifications.create.mockClear();
      const profile = makeDb(donationPaid());
      profile.tx.donation.findUnique.mockResolvedValue({ ...DONATION, scope: 'profile', scopeId: 'acc-yuki' });
      profile.prisma.account.findFirst.mockResolvedValue({ displayName: 'Yuki Moreau', profileSlug: 'dr1-yuki-moreau' });
      await run(profile.prisma, 'evt_d1');
      expect(notifications.create).toHaveBeenCalledWith(
        expect.objectContaining({ recipientId: 'acc-yuki', type: 'donation', message: 'Théo Lambert vous a fait un don de 20 €' }),
      );
    });
  });
});
