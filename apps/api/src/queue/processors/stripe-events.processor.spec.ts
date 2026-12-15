import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { StripeEventsProcessor, SUBSCRIPTION_RENEWAL_JOB, SUBSCRIPTION_RETAG_JOB } from './stripe-events.processor';
import { snapshotSplit } from '../../payments/ledger';
import type { PrismaService } from '../../prisma/prisma.service';
import type { NotificationsService } from '../../notifications/notifications.service';
import { RECEIPT_ISSUER } from '@encre-et-plume/shared';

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

/** MR-4: a renewal (or a proration) the provider could not charge. */
function invoiceFailed(periodEnd: number, subscription = 'sub_stripe_1', attempt = 1, nextAttempt: number | null = 1_767_900_000) {
  return {
    id: 'evt_f1',
    type: 'invoice.payment_failed',
    created: 1_767_700_000,
    data: {
      object: {
        id: 'in_f1',
        amount_paid: 0,
        amount_due: 500,
        attempt_count: attempt,
        next_payment_attempt: nextAttempt,
        currency: 'eur',
        parent: { subscription_details: { subscription, metadata: { subscriptionId: 'sub-1', tierId: 'tier-3' } } },
        lines: { data: [{ period: { end: periodEnd } }] },
      },
    },
  };
}

/** MR-4: the provider ended a subscription (the period of a cancelled one ran out, or its retries did). */
function subscriptionDeleted(canceledAt: number | null = 1_767_600_000) {
  return {
    id: 'evt_del1',
    type: 'customer.subscription.deleted',
    created: 1_767_600_100,
    data: { object: { id: 'sub_stripe_1', object: 'subscription', canceled_at: canceledAt, metadata: { subscriptionId: 'sub-1', tierId: 'tier-3' } } },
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
  supporter: { displayName: 'Théo Lambert', deletedAt: null },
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
  donor: { displayName: 'Théo Lambert', deletedAt: null },
};

function makeDb(payload: unknown) {
  const tx = {
    // The receipt counter's UPDATE … RETURNING (MR-7); every other raw read here is a row lock.
    $queryRaw: jest.fn().mockImplementation((sql: TemplateStringsArray) => {
      const q = sql.join('');
      // The receipt / credit-note counters' UPDATE … RETURNING; a refund's claim (its row locked, still pending).
      // A work's closure (MR-7): open (a live member) unless a test says otherwise.
      return Promise.resolve(q.includes('ReceiptCounter') ? [{ value: 42 }] : q.includes('FROM "Refund"') ? [{ status: 'pending' }] : q.includes('bool_or') ? [{ open: true, closedAt: null }] : []);
    }),
    $executeRaw: jest.fn().mockResolvedValue(1),
    paymentEvent: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ payload }),
    },
    subscription: {
      findUnique: jest.fn().mockResolvedValue(SUB),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    earning: {
      findUnique: jest.fn().mockResolvedValue(null),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'earn-1' }),
      create: jest.fn().mockResolvedValue({ id: 'earn-1' }),
    },
    workCreator: {
      // CURRENT members holding a share: the split in force right now.
      findMany: jest.fn().mockResolvedValue([
        { accountId: 'acc-a', sharePct: 60 },
        { accountId: 'acc-b', sharePct: 40 },
      ]),
      // MR-7: live members left on the work (0 = nobody to receive a payment).
      count: jest.fn().mockResolvedValue(2),
    },
    account: { findUnique: jest.fn().mockResolvedValue({ deletedAt: null }) },
    work: { findUnique: jest.fn().mockResolvedValue({ title: 'Lames de Brume' }) }, // the receipt's frozen description
    // MR-7: the payer's side of each charge, and the refunds.
    payment: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'pay-1' }),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({ id: 'pay-1' }),
    },
    refund: {
      update: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn().mockResolvedValue(null),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ amountCents: 1200, reason: 'request', paymentId: 'pay-1', payment: { earningId: 'earn-1' } }),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: null } }),
      create: jest.fn().mockResolvedValue({ id: 'ref-1' }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    // AD-12: the staff's dispute worklist row.
    dispute: { createMany: jest.fn().mockResolvedValue({ count: 1 }), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    revenueSplit: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: `split-v${data.version}`, ...data })),
    },
    supportTier: { findUnique: jest.fn().mockResolvedValue({ name: 'Mécène' }) },
    donation: {
      findUnique: jest.fn().mockResolvedValue(DONATION),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    userActionLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    // MR-7 fix round 1: the worker's read of the event before its transaction (null here: no provider lookup).
    paymentEvent: { findUnique: jest.fn().mockResolvedValue(null) },
    work: {
      findFirst: jest.fn().mockResolvedValue({ slug: 'lames-de-brume', title: 'Lames de Brume', audienceRating: 'Tous publics', project: { ownerId: 'acc-a' } }),
    },
    account: { findFirst: jest.fn() },
    subscription: { updateMany: jest.fn().mockResolvedValue({ count: 0 }), findUnique: jest.fn().mockResolvedValue({ scope: 'project', scopeId: 'work-1' }), groupBy: jest.fn().mockResolvedValue([]) },
    fundingGoal: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    supportTier: { findMany: jest.fn().mockResolvedValue([]) },
  };
  return { tx, prisma };
}

describe('StripeEventsProcessor', () => {
  let notifications: { create: jest.Mock };

  beforeEach(() => {
    notifications = { create: jest.fn().mockResolvedValue({}) };
  });

  const run = (prisma: unknown, eventId = 'evt_1') =>
    new StripeEventsProcessor(prisma as PrismaService, notifications as unknown as NotificationsService, { enqueue: jest.fn().mockResolvedValue(undefined) } as never).process(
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
        tierId: 'tier-3', // MR-5: what THIS charge paid for, recorded when earned
        reason: 'first',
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
        nextTierId: null,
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

  it('MR-2: a new supporter checks the scope\'s goals after the commit; a goal failure never fails the money job', async () => {
    const { prisma } = makeDb(invoicePaid());
    await run(prisma);
    expect(prisma.fundingGoal.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { workId: 'work-1', reachedAt: null } }));
    prisma.fundingGoal.findMany.mockRejectedValue(new Error('db down'));
    await expect(run(prisma)).resolves.toBeUndefined();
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
  describe('F-16: the scope owner is e-mailed a new supporter or a donation (Soutiens & réactions), the in-app sentence', () => {
    const runWith = (prisma: unknown, eventId: string, email: { sendToAccount: jest.Mock }) =>
      new StripeEventsProcessor(prisma as never, notifications as never, { enqueue: jest.fn() } as never, {} as never, {} as never, email as never).process({ eventId }, {} as Job);

    it('a paid donation: support_received (donation) to the owner, keyed by the donation', async () => {
      const { prisma } = makeDb(donationPaid());
      const email = { sendToAccount: jest.fn().mockResolvedValue(undefined) };
      await runWith(prisma, 'evt_d1', email);
      expect(email.sendToAccount).toHaveBeenCalledWith(
        'support_received',
        'acc-a',
        { kind: 'donation', notice: 'Théo Lambert a fait un don de 20 € à « Lames de Brume »', url: 'http://localhost:3000/revenus/dons' },
        { idempotencyKey: 'support-received-don-1' },
      );
    });

    it('a first activation: support_received (subscription), keyed by the event; an e-mail failure keeps the in-app notice', async () => {
      const { prisma } = makeDb(invoicePaid());
      const email = { sendToAccount: jest.fn().mockRejectedValue(new Error('redis down')) };
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      await runWith(prisma, 'evt_1', email);
      expect(email.sendToAccount).toHaveBeenCalledWith(
        'support_received',
        'acc-a',
        { kind: 'subscription', notice: 'Théo Lambert soutient « Lames de Brume » (palier Mécène)', url: 'http://localhost:3000/revenus' },
        { idempotencyKey: 'support-received-evt_1' },
      );
      expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ type: 'support', recipientId: 'acc-a' }));
    });
  });

  describe('MR-4 lifecycle (renewal, payment failure, end), idempotent in the event transaction', () => {
    const PAID_THROUGH = new Date(1_767_600_000 * 1000);

    it('a renewal that failed: the row goes past_due (« À risque »), nothing else moves', async () => {
      const { tx, prisma } = makeDb(invoiceFailed(1_770_200_000));
      tx.subscription.findUnique.mockResolvedValue({ ...SUB, status: 'active', providerRef: 'sub_stripe_1', currentPeriodEnd: PAID_THROUGH });
      await run(prisma, 'evt_f1');
      expect(tx.subscription.updateMany).toHaveBeenCalledWith({ where: { id: 'sub-1', status: 'active' }, data: { status: 'past_due' } });
      expect(tx.earning.create).not.toHaveBeenCalled();
    });

    describe('F-16: the supporter is told by e-mail (mandatory, money), the first failure and every relance', () => {
      const runWith = (prisma: unknown, email: { sendToAccount: jest.Mock }) =>
        new StripeEventsProcessor(prisma as never, notifications as never, { enqueue: jest.fn() } as never, {} as never, {} as never, email as never).process({ eventId: 'evt_f1' }, {} as Job);

      it('a renewal that failed: payment_failed to the supporter, the page title, the amount due, the next try, keyed by the event', async () => {
        const { tx, prisma } = makeDb(invoiceFailed(1_770_200_000));
        tx.subscription.findUnique.mockResolvedValue({ ...SUB, status: 'active', providerRef: 'sub_stripe_1', currentPeriodEnd: PAID_THROUGH });
        const email = { sendToAccount: jest.fn().mockResolvedValue(undefined) };
        await runWith(prisma, email);
        expect(email.sendToAccount).toHaveBeenCalledWith(
          'payment_failed',
          'acc-fan',
          { pageTitle: 'Lames de Brume', amount: '5 €', attempt: '1', nextAttempt: '8 janvier 2026', url: 'http://localhost:3000/mes-abonnements' },
          { idempotencyKey: 'payment-failed-evt_f1' },
        );
      });

      it('a retry that failed again on a past_due row is the relance (its attempt count, no next try = the last one)', async () => {
        const { tx, prisma } = makeDb(invoiceFailed(1_770_200_000, 'sub_stripe_1', 4, null));
        tx.subscription.findUnique.mockResolvedValue({ ...SUB, status: 'past_due', providerRef: 'sub_stripe_1', currentPeriodEnd: PAID_THROUGH });
        const email = { sendToAccount: jest.fn().mockResolvedValue(undefined) };
        await runWith(prisma, email);
        expect(email.sendToAccount).toHaveBeenCalledWith('payment_failed', 'acc-fan', expect.objectContaining({ attempt: '4', nextAttempt: undefined }), { idempotencyKey: 'payment-failed-evt_f1' });
      });

      it('a refused proration (the period is already paid) or a cancelled row: no e-mail', async () => {
        const proration = makeDb(invoiceFailed(1_767_600_000));
        proration.tx.subscription.findUnique.mockResolvedValue({ ...SUB, status: 'active', providerRef: 'sub_stripe_1', currentPeriodEnd: PAID_THROUGH });
        const email = { sendToAccount: jest.fn() };
        await runWith(proration.prisma, email);
        const cancelled = makeDb(invoiceFailed(1_770_200_000));
        cancelled.tx.subscription.findUnique.mockResolvedValue({ ...SUB, status: 'cancelled', providerRef: 'sub_stripe_1', currentPeriodEnd: PAID_THROUGH });
        await runWith(cancelled.prisma, email);
        expect(email.sendToAccount).not.toHaveBeenCalled();
      });

      it('an e-mail failure never fails the (already committed) event job', async () => {
        const { tx, prisma } = makeDb(invoiceFailed(1_770_200_000));
        tx.subscription.findUnique.mockResolvedValue({ ...SUB, status: 'active', providerRef: 'sub_stripe_1', currentPeriodEnd: PAID_THROUGH });
        jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
        await expect(runWith(prisma, { sendToAccount: jest.fn().mockRejectedValue(new Error('redis down')) })).resolves.toBeUndefined();
      });
    });

    it('a failed charge for the PAID period (an upgrade\'s proration) or of another provider subscription leaves the row alone', async () => {
      const proration = makeDb(invoiceFailed(1_767_600_000));
      proration.tx.subscription.findUnique.mockResolvedValue({ ...SUB, status: 'active', providerRef: 'sub_stripe_1', currentPeriodEnd: PAID_THROUGH });
      await run(proration.prisma, 'evt_f1');
      expect(proration.tx.subscription.updateMany).not.toHaveBeenCalled();

      const other = makeDb(invoiceFailed(1_770_200_000, 'sub_stripe_OTHER'));
      other.tx.subscription.findUnique.mockResolvedValue({ ...SUB, status: 'active', providerRef: 'sub_stripe_1', currentPeriodEnd: PAID_THROUGH });
      await run(other.prisma, 'evt_f1');
      expect(other.tx.subscription.updateMany).not.toHaveBeenCalled();
    });

    it('the retry went through (paid-through moves forward): past_due → active, the earning recorded, no « new supporter » notice', async () => {
      const { tx, prisma } = makeDb(invoicePaid({ eventId: 'evt_r', invoiceId: 'in_r' }));
      tx.subscription.findUnique.mockResolvedValue({ ...SUB, status: 'past_due', providerRef: 'sub_stripe_1', startedAt: new Date('2026-06-01'), currentPeriodEnd: new Date('2025-12-01') });
      await run(prisma, 'evt_r');
      expect(tx.earning.create).toHaveBeenCalled();
      expect(tx.subscription.update).toHaveBeenCalledWith({
        where: { id: 'sub-1' },
        data: expect.objectContaining({ status: 'active', currentPeriodEnd: PAID_THROUGH, startedAt: new Date('2026-06-01') }),
      });
      expect(notifications.create).not.toHaveBeenCalled();
    });

    it('…but a charge that does NOT move paid-through forward never revives a past_due subscription', async () => {
      const { tx, prisma } = makeDb(invoicePaid({ eventId: 'evt_r2', invoiceId: 'in_r2', amount: 300 }));
      tx.subscription.findUnique.mockResolvedValue({ ...SUB, status: 'past_due', providerRef: 'sub_stripe_1', startedAt: new Date('2026-06-01'), currentPeriodEnd: PAID_THROUGH });
      await run(prisma, 'evt_r2');
      const { data } = tx.subscription.update.mock.calls[0][0];
      expect(data.status).toBe('past_due');
      expect(data).not.toHaveProperty('currentPeriodEnd');
    });

    it('a charge landing on a CANCELLED row (an upgrade paid after the cancel) records the money but never revives it, nor moves its end back', async () => {
      const later = new Date(1_769_000_000 * 1000);
      const { tx, prisma } = makeDb(invoicePaid({ eventId: 'evt_p', invoiceId: 'in_p', amount: 400 }));
      tx.subscription.findUnique.mockResolvedValue({ ...SUB, status: 'cancelled', providerRef: 'sub_stripe_1', startedAt: new Date('2026-06-01'), currentPeriodEnd: later });
      await run(prisma, 'evt_p');
      expect(tx.earning.create).toHaveBeenCalledWith({ data: expect.objectContaining({ amountCents: 400, providerRef: 'in_p' }) });
      const { data } = tx.subscription.update.mock.calls[0][0];
      expect(data.status).toBe('cancelled');
      expect(data).not.toHaveProperty('currentPeriodEnd'); // the later paid-through date stays
      expect(notifications.create).not.toHaveBeenCalled();
    });

    it('DOWNGRADE AT THE PERIOD END: the renewal lands the scheduled tier and clears it', async () => {
      const { tx, prisma } = makeDb(invoicePaid({ eventId: 'evt_ren', invoiceId: 'in_ren', amount: 300 }));
      tx.subscription.findUnique.mockResolvedValue({
        ...SUB, status: 'active', tierId: 'tier-mecene', nextTierId: 'tier-lecture', providerRef: 'sub_stripe_1', startedAt: new Date('2026-06-01'), currentPeriodEnd: new Date('2025-12-01'),
      });
      await run(prisma, 'evt_ren');
      expect(tx.subscription.update).toHaveBeenCalledWith({
        where: { id: 'sub-1' },
        data: expect.objectContaining({ tierId: 'tier-lecture', nextTierId: null, currentPeriodEnd: PAID_THROUGH }),
      });
      // The downgrade was the supporter's action when scheduled (logged by the API then), not now.
      expect(tx.userActionLog.create).not.toHaveBeenCalled();
    });

    it('…while a charge inside the paid period never lands it early (the row keeps its tier and its schedule)', async () => {
      const { tx, prisma } = makeDb(invoicePaid({ eventId: 'evt_mid', invoiceId: 'in_mid', amount: 100 }));
      tx.subscription.findUnique.mockResolvedValue({
        ...SUB, status: 'active', tierId: 'tier-mecene', nextTierId: 'tier-lecture', providerRef: 'sub_stripe_1', startedAt: new Date('2026-06-01'), currentPeriodEnd: PAID_THROUGH,
      });
      await run(prisma, 'evt_mid');
      const { data } = tx.subscription.update.mock.calls[0][0];
      expect(data.tierId).toBe('tier-mecene');
      expect(data).not.toHaveProperty('nextTierId');
    });

    it('an upgrade\'s proration (inside the paid period) moves the row to the tier it paid for, a tier of the same scope only', async () => {
      const proration = (upgradeTierId: string) => {
        const e = invoicePaid({ eventId: 'evt_up', invoiceId: 'in_up', amount: 450 });
        e.data.object.parent.subscription_details.metadata = { subscriptionId: 'sub-1', tierId: 'tier-1', upgradeTierId } as never;
        return e;
      };
      const ok = makeDb(proration('tier-4'));
      Object.assign(ok.tx.supportTier, { findFirst: jest.fn().mockResolvedValue({ id: 'tier-4' }) });
      ok.tx.subscription.findUnique.mockResolvedValue({ ...SUB, status: 'active', tierId: 'tier-1', providerRef: 'sub_stripe_1', startedAt: new Date('2026-06-01'), currentPeriodEnd: PAID_THROUGH });
      await run(ok.prisma, 'evt_up');
      expect((ok.tx.supportTier as unknown as { findFirst: jest.Mock }).findFirst).toHaveBeenCalledWith({ where: { id: 'tier-4', scope: 'project', scopeId: 'work-1' }, select: { id: true } });
      expect(ok.tx.subscription.update.mock.calls[0][0].data.tierId).toBe('tier-4');
      // AD-10: the upgrade the bank confirmed after the API answered is the supporter's change, logged once, in
      // this event's transaction (it commits or rolls back with the money write).
      expect(ok.tx.userActionLog.create.mock.calls).toEqual([[{ data: { actorId: 'acc-fan', action: 'subscription_change', targetType: 'work', targetId: 'work-1' } }]]);

      // The API (or an earlier delivery) already moved the tier: nothing to log here.
      const moved = makeDb(proration('tier-4'));
      moved.tx.subscription.findUnique.mockResolvedValue({ ...SUB, status: 'active', tierId: 'tier-4', providerRef: 'sub_stripe_1', startedAt: new Date('2026-06-01'), currentPeriodEnd: PAID_THROUGH });
      await run(moved.prisma, 'evt_up');
      expect(moved.tx.userActionLog.create).not.toHaveBeenCalled();

      const foreign = makeDb(proration('tier-elsewhere'));
      Object.assign(foreign.tx.supportTier, { findFirst: jest.fn().mockResolvedValue(null) });
      foreign.tx.subscription.findUnique.mockResolvedValue({ ...SUB, status: 'active', tierId: 'tier-1', providerRef: 'sub_stripe_1', startedAt: new Date('2026-06-01'), currentPeriodEnd: PAID_THROUGH });
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      await run(foreign.prisma, 'evt_up');
      expect(foreign.tx.subscription.update.mock.calls[0][0].data.tierId).toBe('tier-1');
      expect(foreign.tx.userActionLog.create).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    it('MR-5: each charge records, when earned, the tier it paid for and why: a renewal at the scheduled tier, an upgrade\'s proration at its tier', async () => {
      const renewal = makeDb(invoicePaid({ eventId: 'evt_ren', invoiceId: 'in_ren', amount: 300 }));
      renewal.tx.subscription.findUnique.mockResolvedValue({
        ...SUB, status: 'active', tierId: 'tier-mecene', nextTierId: 'tier-lecture', providerRef: 'sub_stripe_1', startedAt: new Date('2026-06-01'), currentPeriodEnd: new Date('2025-12-01'),
      });
      await run(renewal.prisma, 'evt_ren');
      expect(renewal.tx.earning.create).toHaveBeenCalledWith({ data: expect.objectContaining({ tierId: 'tier-lecture', reason: 'renewal' }) });

      // The API may have moved the row first (« whichever lands first »): still the upgrade's charge.
      const up = invoicePaid({ eventId: 'evt_up', invoiceId: 'in_up', amount: 450 });
      up.data.object.parent.subscription_details.metadata = { subscriptionId: 'sub-1', tierId: 'tier-1', upgradeTierId: 'tier-4' } as never;
      const upgrade = makeDb(up);
      upgrade.tx.subscription.findUnique.mockResolvedValue({ ...SUB, status: 'active', tierId: 'tier-4', providerRef: 'sub_stripe_1', startedAt: new Date('2026-06-01'), currentPeriodEnd: PAID_THROUGH });
      await run(upgrade.prisma, 'evt_up');
      expect(upgrade.tx.earning.create).toHaveBeenCalledWith({ data: expect.objectContaining({ amountCents: 450, tierId: 'tier-4', reason: 'upgrade' }) });
    });

    it('the provider ended the subscription: active / past_due → cancelled at the provider\'s time; a cancelled row keeps its own cancel time', async () => {
      const { tx, prisma } = makeDb(subscriptionDeleted());
      await run(prisma, 'evt_del1');
      expect(tx.subscription.updateMany).toHaveBeenCalledWith({
        where: { id: 'sub-1', providerRef: 'sub_stripe_1', status: { in: ['active', 'past_due'] } },
        data: { status: 'cancelled', cancelledAt: new Date(1_767_600_000 * 1000) },
      });

      const noTime = makeDb(subscriptionDeleted(null));
      await run(noTime.prisma, 'evt_del1');
      expect(noTime.tx.subscription.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: 'cancelled', cancelledAt: new Date(1_767_600_100 * 1000) } }),
      );
    });

    it('a subscription event that is not ours (no subscription id in its metadata) writes nothing', async () => {
      const { tx, prisma } = makeDb({ ...subscriptionDeleted(), data: { object: { id: 'sub_x', metadata: {} } } });
      await run(prisma, 'evt_del1');
      expect(tx.subscription.updateMany).not.toHaveBeenCalled();
    });

    describe('MR-4 × MR-6: the provider subscription names the tier its next invoices pay for', () => {
      const upgradeCharge = () => {
        const e = invoicePaid({ eventId: 'evt_up', invoiceId: 'in_up', amount: 450 });
        e.data.object.parent.subscription_details.metadata = { subscriptionId: 'sub-1', tierId: 'tier-1', upgradeTierId: 'tier-4' } as never;
        return e;
      };
      const ACTIVE = { ...SUB, status: 'active', tierId: 'tier-1', providerRef: 'sub_stripe_1', startedAt: new Date('2026-06-01'), currentPeriodEnd: PAID_THROUGH };

      it('an upgrade paid (after a bank confirmation too: nobody else retags then) queues the retag, keyed by the event', async () => {
        const { tx, prisma } = makeDb(upgradeCharge());
        Object.assign(tx.supportTier, { findFirst: jest.fn().mockResolvedValue({ id: 'tier-4' }) });
        tx.subscription.findUnique.mockResolvedValue(ACTIVE);
        const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
        await new StripeEventsProcessor(prisma as never, notifications as never, queue as never, {} as never).process({ eventId: 'evt_up' }, {} as Job);
        expect(queue.enqueue).toHaveBeenCalledWith('stripe-events', SUBSCRIPTION_RETAG_JOB, { subscriptionId: 'sub-1' }, expect.objectContaining({ idempotencyKey: 'retag-evt_up' }));
        expect(notifications.create).not.toHaveBeenCalled();
      });

      it('the retag job, under the MR-4 change mutex, tags the tier the row bills next (a downgrade made since wins); a failure rejects: retried', async () => {
        const provider = { retagTier: jest.fn().mockResolvedValue(undefined) };
        const redis = { setNx: jest.fn().mockResolvedValue(true), delIfEquals: jest.fn().mockResolvedValue(undefined) };
        const prisma = { subscription: { findUnique: jest.fn().mockResolvedValue({ providerRef: 'sub_stripe_1', status: 'active', tierId: 'tier-4', nextTierId: 'tier-2' }) } };
        const job = { name: SUBSCRIPTION_RETAG_JOB } as Job;
        const worker = new StripeEventsProcessor(prisma as never, notifications as never, {} as never, provider as never, redis as never);
        await worker.process({ subscriptionId: 'sub-1' } as never, job);
        expect(redis.setNx).toHaveBeenCalledWith('sub-change:sub-1', expect.any(String), expect.any(Number));
        expect(provider.retagTier).toHaveBeenCalledWith('sub_stripe_1', 'sub-1', 'tier-2');
        expect(redis.delIfEquals).toHaveBeenCalledWith('sub-change:sub-1', redis.setNx.mock.calls[0][1]);
        // A change in progress holds the mutex: retried later, the provider untouched.
        redis.setNx.mockResolvedValueOnce(false);
        provider.retagTier.mockClear();
        await expect(worker.process({ subscriptionId: 'sub-1' } as never, job)).rejects.toThrow();
        expect(provider.retagTier).not.toHaveBeenCalled();
        // A subscription that ended needs no tag.
        prisma.subscription.findUnique.mockResolvedValueOnce({ providerRef: 'sub_stripe_1', status: 'cancelled', tierId: 'tier-4', nextTierId: null });
        await worker.process({ subscriptionId: 'sub-1' } as never, job);
        expect(provider.retagTier).not.toHaveBeenCalled();
      });

      it('a renewal whose invoice still carries the OLD tier tag is attributed to the row\'s tier, never the tag', async () => {
        const renewal = invoicePaid({ eventId: 'evt_ren', invoiceId: 'in_ren', amount: 1200 });
        renewal.data.object.parent.subscription_details.metadata = { subscriptionId: 'sub-1', tierId: 'tier-1', upgradeTierId: 'tier-4' } as never;
        const { tx, prisma } = makeDb(renewal);
        tx.subscription.findUnique.mockResolvedValue({ ...ACTIVE, tierId: 'tier-4', currentPeriodEnd: new Date('2025-12-01') });
        const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
        await new StripeEventsProcessor(prisma as never, notifications as never, queue as never, {} as never).process({ eventId: 'evt_ren' }, {} as Job);
        expect(tx.earning.create).toHaveBeenCalledWith({ data: expect.objectContaining({ tierId: 'tier-4', reason: 'renewal' }) });
        expect(queue.enqueue).not.toHaveBeenCalled();
      });
    });

    it('MR-6: a payout account the provider (re)checked: its method follows `payouts_enabled`, matched by the provider account id', async () => {
      const event = { id: 'evt_acct', type: 'account.updated', created: 1_767_600_000, data: { object: { id: 'acct_1', object: 'account', payouts_enabled: true } } };
      const { tx, prisma } = makeDb(event);
      Object.assign(tx, { payoutMethod: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) } });
      await run(prisma, 'evt_acct');
      // Fix round 1: never an event OLDER than the last one applied (delivered out of order, an older state never wins).
      // MR-7 carry: one of the same second still applies (the provider's time is in whole seconds: a later change in
      // that second must not be dropped).
      const at = new Date(1_767_600_000 * 1000);
      expect((tx as unknown as { payoutMethod: { updateMany: jest.Mock } }).payoutMethod.updateMany).toHaveBeenCalledWith({
        where: { providerRef: 'acct_1', OR: [{ providerEventAt: null }, { providerEventAt: { lte: at } }] },
        data: { verified: true, providerEventAt: at },
      });
      expect(tx.earning.create).not.toHaveBeenCalled();
    });

    it('MR-6 fix round 1: the bank refused a payout account\'s payout: our latest payout there is flagged and its creator told', async () => {
      const event = { id: 'evt_pof', type: 'payout.failed', account: 'acct_1', created: 1_767_700_000, data: { object: { id: 'po_bank', object: 'payout', amount: 2260, failure_code: 'account_closed', created: 1_767_690_000 } } };
      const { tx, prisma } = makeDb(event);
      const payout = { findFirst: jest.fn().mockResolvedValue({ id: 'po-1', creatorId: 'acc-owner', netCents: 2260 }), update: jest.fn().mockResolvedValue({}) };
      Object.assign(tx, { payout });
      await run(prisma, 'evt_pof');
      expect(payout.findFirst).toHaveBeenCalledWith({
        where: { destinationRef: 'acct_1', status: 'paid', bankFailedAt: null, paidAt: { lte: new Date(1_767_690_000 * 1000) } },
        orderBy: { paidAt: 'desc' },
        select: { id: true, creatorId: true, netCents: true },
      });
      expect(payout.update).toHaveBeenCalledWith({ where: { id: 'po-1' }, data: { bankFailedAt: new Date(1_767_700_000 * 1000), bankFailureCode: 'account_closed' } });
      expect(notifications.create).toHaveBeenCalledWith({
        recipientId: 'acc-owner',
        type: 'payout',
        refId: 'po-1',
        message: 'Votre banque a refusé le virement de 22,60 € : vérifiez votre IBAN dans Revenus, onglet Versements. La somme reste à votre disposition.',
      });
    });

    it('F-16: the bank refusal is e-mailed too (mandatory), the same sentence as in the app, keyed by the event', async () => {
      const event = { id: 'evt_pof', type: 'payout.failed', account: 'acct_1', created: 1_767_700_000, data: { object: { id: 'po_bank', object: 'payout', amount: 2260, failure_code: 'account_closed', created: 1_767_690_000 } } };
      const { tx, prisma } = makeDb(event);
      Object.assign(tx, { payout: { findFirst: jest.fn().mockResolvedValue({ id: 'po-1', creatorId: 'acc-owner', netCents: 2260 }), update: jest.fn().mockResolvedValue({}) } });
      const email = { sendToAccount: jest.fn().mockResolvedValue(undefined) };
      await new StripeEventsProcessor(prisma as never, notifications as never, {} as never, {} as never, {} as never, email as never).process({ eventId: 'evt_pof' }, {} as Job);
      expect(email.sendToAccount).toHaveBeenCalledWith(
        'payout_failed',
        'acc-owner',
        { notice: 'Votre banque a refusé le virement de 22,60 € : vérifiez votre IBAN dans Revenus, onglet Versements. La somme reste à votre disposition.', url: 'http://localhost:3000/revenus/versements' },
        { idempotencyKey: 'payout-bank-failed-evt_pof' },
      );
    });

    it('MR-6 fix round 1: a later payout the bank accepted clears the flag', async () => {
      const event = { id: 'evt_pop', type: 'payout.paid', account: 'acct_1', created: 1_767_800_000, data: { object: { id: 'po_bank2', object: 'payout', amount: 2260 } } };
      const { tx, prisma } = makeDb(event);
      const payout = { updateMany: jest.fn().mockResolvedValue({ count: 1 }) };
      Object.assign(tx, { payout });
      await run(prisma, 'evt_pop');
      expect(payout.updateMany).toHaveBeenCalledWith({ where: { destinationRef: 'acct_1', bankFailedAt: { not: null, lt: new Date(1_767_800_000 * 1000) } }, data: { bankFailedAt: null, bankFailureCode: null } });
    });

    it('the worker LOCKS the subscription row before reading it (short event transaction, no network call): a concurrent cancel is never overwritten', async () => {
      const ID = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
      const e = invoicePaid({ eventId: 'evt_l', invoiceId: 'in_l' });
      e.data.object.parent.subscription_details.metadata = { subscriptionId: ID, tierId: 'tier-3' };
      const { tx, prisma } = makeDb(e);
      const order: string[] = [];
      tx.$queryRaw.mockImplementation(async (sql: TemplateStringsArray) => {
        order.push(sql.join('?'));
        return sql.join('').includes('ReceiptCounter') ? [{ value: 1 }] : sql.join('').includes('bool_or') ? [{ open: true }] : [];
      });
      tx.subscription.findUnique.mockImplementation(async () => (order.push('read'), { ...SUB, id: ID }));
      await run(prisma, 'evt_l');
      expect(order[0]).toMatch(/SELECT id FROM "Subscription" WHERE id = \?::uuid FOR UPDATE/);
      expect(order[1]).toBe('read');
      expect(tx.$queryRaw.mock.calls[0].slice(1)).toEqual([ID]);

      const failed = makeDb({ ...invoiceFailed(1_770_200_000), data: { object: { ...invoiceFailed(1_770_200_000).data.object, parent: { subscription_details: { subscription: 'sub_stripe_1', metadata: { subscriptionId: ID } } } } } });
      await run(failed.prisma, 'evt_f1');
      expect(failed.tx.$queryRaw).toHaveBeenCalled();
    });

    describe('the fake provider\'s renewals (it charges no card): the renewal job', () => {
      const due = {
        id: 'sub-1',
        providerRef: 'sub_sim_sub-1',
        tierId: 'tier-mecene',
        nextTierId: 'tier-lecture',
        currentPeriodEnd: PAID_THROUGH,
        tier: { priceCents: 1200 },
        nextTier: { priceCents: 300 },
      };
      const renewalDb = () => {
        const { tx, prisma } = makeDb(null);
        Object.assign(tx.paymentEvent, { createMany: jest.fn().mockResolvedValue({ count: 1 }) });
        tx.subscription.findUnique.mockResolvedValue({ ...SUB, status: 'active', tierId: 'tier-mecene', nextTierId: 'tier-lecture', providerRef: 'sub_sim_sub-1', startedAt: new Date('2026-06-01'), currentPeriodEnd: PAID_THROUGH });
        Object.assign(prisma.subscription, { findMany: jest.fn().mockResolvedValue([due]) });
        return { tx, prisma: prisma as typeof prisma & { subscription: { findMany: jest.Mock } } };
      };

      it('renews each running subscription whose period is over, as the provider event it would be: stored, applied once, in one transaction', async () => {
        const { tx, prisma } = renewalDb();
        await new StripeEventsProcessor(prisma as never, notifications as never).process({} as never, { name: SUBSCRIPTION_RENEWAL_JOB } as Job);
        expect(prisma.subscription.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: { status: 'active', currentPeriodEnd: { lte: expect.any(Date) } } }),
        );
        const stored = (tx.paymentEvent as unknown as { createMany: jest.Mock }).createMany.mock.calls[0][0];
        expect(stored.skipDuplicates).toBe(true);
        expect(stored.data[0].eventId).toBe(`evt_sim_renew_sub-1_${1_767_600_000}`);
        // The next month at the SCHEDULED tier's price, which the renewal lands.
        expect(tx.earning.create).toHaveBeenCalledWith({ data: expect.objectContaining({ amountCents: 300, providerRef: `in_sim_renew_sub-1_${1_767_600_000}` }) });
        expect(tx.subscription.update).toHaveBeenCalledWith({
          where: { id: 'sub-1' },
          data: expect.objectContaining({ tierId: 'tier-lecture', nextTierId: null, currentPeriodEnd: new Date((1_767_600_000 + 30 * 24 * 3600) * 1000) }),
        });
      });

      it('a period already renewed (a re-run, another worker) is not applied twice', async () => {
        const { tx, prisma } = renewalDb();
        (tx.paymentEvent as unknown as { createMany: jest.Mock }).createMany.mockResolvedValue({ count: 0 });
        await new StripeEventsProcessor(prisma as never, notifications as never).process({} as never, { name: SUBSCRIPTION_RENEWAL_JOB } as Job);
        expect(tx.earning.create).not.toHaveBeenCalled();
        expect(tx.subscription.update).not.toHaveBeenCalled();
      });

      it('…and does nothing with a real provider (its own renewals do it), even if the job outlived a switch', async () => {
        const key = process.env['STRIPE_SECRET_KEY'];
        process.env['STRIPE_SECRET_KEY'] = 'sk_test_1';
        try {
          const { prisma } = renewalDb();
          await new StripeEventsProcessor(prisma as never, notifications as never).process({} as never, { name: SUBSCRIPTION_RENEWAL_JOB } as Job);
          expect(prisma.subscription.findMany).not.toHaveBeenCalled();
        } finally {
          if (key === undefined) delete process.env['STRIPE_SECRET_KEY'];
          else process.env['STRIPE_SECRET_KEY'] = key;
        }
      });
    });
  });

  describe('MR-7: the payer\'s side of each charge (receipts), refunds and disputes', () => {
    let queue: { enqueue: jest.Mock };
    let email: { send: jest.Mock };

    function mr7Db(payload: unknown) {
      const db = makeDb(payload);
      Object.assign(db.prisma, {
        payment: {
          findUnique: jest.fn().mockResolvedValue({
            kind: 'subscription', scope: 'project', scopeId: 'work-1', amountCents: 1200, receiptNumber: 42, paidAt: new Date('2026-12-03T10:00:00Z'), tierId: 'tier-3', payerId: 'acc-fan',
            description: 'Abonnement, palier Mécène : Lames de Brume',
            payer: { email: 'theo@example.test', displayName: 'Théo Lambert', deletedAt: null },
          }),
        },
        supportTier: { findUnique: jest.fn().mockResolvedValue({ name: 'Mécène' }) },
        work: { ...db.prisma.work, findMany: jest.fn().mockResolvedValue([{ id: 'work-1', title: 'Lames de Brume' }]), findUnique: jest.fn().mockResolvedValue({ title: 'Lames de Brume' }) },
        account: { ...db.prisma.account, findMany: jest.fn().mockResolvedValue([]) },
      });
      return db;
    }
    const runMr7 = (prisma: unknown, eventId = 'evt_1') =>
      new StripeEventsProcessor(prisma as PrismaService, notifications as unknown as NotificationsService, queue as never, undefined, undefined, email as never).process({ eventId }, {} as Job);

    beforeEach(() => {
      queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
      email = { send: jest.fn().mockResolvedValue(undefined) };
    });

    it('a paid invoice gets its Payment, numbered on the gap-free receipt counter IN the money transaction, linked to its earning', async () => {
      const { tx, prisma } = mr7Db(invoicePaid());
      await runMr7(prisma);
      const counter = tx.$queryRaw.mock.calls.find(([sql]: [TemplateStringsArray]) => sql.join('').includes('ReceiptCounter'));
      expect(counter![0].join('')).toMatch(/UPDATE "ReceiptCounter" SET value = value \+ 1 WHERE id = 1 RETURNING value/);
      expect(tx.payment.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          payerId: 'acc-fan', kind: 'subscription', refId: 'sub-1', scope: 'project', scopeId: 'work-1', tierId: 'tier-3',
          amountCents: 1200, currency: 'eur', providerRef: 'in_1', earningId: 'earn-1', status: 'paid', receiptNumber: 42,
          paidAt: new Date(1_765_000_000 * 1000), createdAt: new Date(1_765_000_000 * 1000),
          // Fix round 1: the receipt frozen when issued (names of that day, the issuer, the legal notice's link).
          description: 'Abonnement, palier Mécène : Lames de Brume', issuer: RECEIPT_ISSUER, legalUrl: 'http://localhost:3000/mentions-legales',
        }),
        select: { id: true },
      });
    });

    it('…and the payer gets the receipt by e-mail after commit, once (keyed by the payment)', async () => {
      const { prisma } = mr7Db(invoicePaid());
      await runMr7(prisma);
      expect(email.send).toHaveBeenCalledWith(
        'payment_receipt',
        'theo@example.test',
        expect.objectContaining({ receiptNumber: 'EP-000042', description: 'Abonnement, palier Mécène : Lames de Brume', amount: '12,00 €', date: '3 décembre 2026' }),
        { idempotencyKey: 'receipt-pay-1' },
      );
    });

    it('fix round 2: a subscription receipt confirms the waiver the supporter gave, with its date (C. conso L221-13)', async () => {
      const { prisma } = mr7Db(invoicePaid());
      (prisma as unknown as { payment: { findUnique: jest.Mock } }).payment.findUnique.mockResolvedValue({
        description: 'Abonnement, palier Mécène : Lames de Brume', amountCents: 1200, receiptNumber: 42, paidAt: new Date('2026-12-03T10:00:00Z'),
        withdrawalWaivedAt: new Date('2026-12-03T09:58:00Z'), payer: { email: 'theo@example.test', displayName: 'Théo Lambert', deletedAt: null },
      });
      await runMr7(prisma);
      expect(email.send).toHaveBeenCalledWith(
        'payment_receipt',
        'theo@example.test',
        expect.objectContaining({ waiver: "Le 3 décembre 2026, vous avez demandé l'accès immédiat aux contenus de cet abonnement et reconnu perdre votre droit de rétractation (article L. 221-28 du Code de la consommation)." }),
        expect.anything(),
      );
    });

    it('a redelivered charge (its earning is there) makes no second payment and sends no second receipt', async () => {
      const { tx, prisma } = mr7Db(invoicePaid());
      tx.earning.findUnique.mockResolvedValue({ id: 'earn-1' });
      await runMr7(prisma);
      expect(tx.payment.create).not.toHaveBeenCalled();
      expect(email.send).not.toHaveBeenCalled();
    });

    it('an attempt that failed first, then paid (the provider retried the same invoice), becomes the paid payment with its number', async () => {
      const { tx, prisma } = mr7Db(invoicePaid());
      tx.payment.findUnique.mockResolvedValue({ id: 'pay-0', status: 'failed' });
      await runMr7(prisma);
      expect(tx.payment.update).toHaveBeenCalledWith({ where: { id: 'pay-0' }, data: expect.objectContaining({ status: 'paid', receiptNumber: 42 }), select: { id: true } });
      expect(tx.payment.create).not.toHaveBeenCalled();
    });

    it('a refused charge is in the payer\'s history as failed (no receipt number), never over a paid one', async () => {
      const failed = invoiceFailed(1_770_200_000);
      (failed.data.object as Record<string, unknown>)['amount_due'] = 1200;
      const { tx, prisma } = mr7Db(failed);
      tx.subscription.findUnique.mockResolvedValue({ ...SUB, status: 'active', providerRef: 'sub_stripe_1' });
      await runMr7(prisma, 'evt_f1');
      expect(tx.payment.createMany).toHaveBeenCalledWith({
        data: [expect.objectContaining({ payerId: 'acc-fan', providerRef: 'in_f1', amountCents: 1200, status: 'failed' })],
        skipDuplicates: true,
      });
      expect(tx.payment.createMany.mock.calls[0][0].data[0]).not.toHaveProperty('receiptNumber');
    });

    it('F-14: a first payment for a work nobody is left on is refunded in full: the subscription stops with no access, no new-supporter notice', async () => {
      const { tx, prisma } = mr7Db(invoicePaid());
      // The last member left a day before the charge.
      tx.$queryRaw.mockImplementation((sql: TemplateStringsArray) => {
        const q = sql.join('');
        return Promise.resolve(q.includes('ReceiptCounter') ? [{ value: 42 }] : q.includes('bool_or') ? [{ open: false, closedAt: new Date((1_765_000_000 - 86_400) * 1000) }] : []);
      });
      tx.payment.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: 'paid', amountCents: 1200, refundedCents: 0 });
      await runMr7(prisma);
      expect(tx.$queryRaw.mock.calls.some(([sql]: [TemplateStringsArray]) => sql.join('').includes('bool_or'))).toBe(true);
      const update = tx.subscription.update.mock.calls[0][0];
      expect(update.data.status).toBe('cancelled');
      expect(update.data.currentPeriodEnd).toEqual(update.data.cancelledAt); // access ends at once
      expect(tx.refund.create).toHaveBeenCalledWith({ data: { paymentId: 'pay-1', amountCents: 1200, reason: 'closed', requestId: null, actorId: null } });
      expect(queue.enqueue).toHaveBeenCalledWith('payouts', 'refund', { refundId: 'ref-1' }, expect.objectContaining({ idempotencyKey: 'refund-ref-1' }));
      expect(notifications.create).toHaveBeenCalledTimes(1);
      expect(notifications.create).toHaveBeenCalledWith({
        recipientId: 'acc-fan',
        type: 'payment',
        refId: 'pay-1',
        message: 'La page de soutien de « Lames de Brume » a fermé : votre paiement de 12,00 € vous est remboursé intégralement, et aucun autre prélèvement ne sera effectué.',
      });
      expect(email.send).toHaveBeenCalledWith('refund_update', 'theo@example.test', expect.objectContaining({ displayName: 'Théo Lambert' }), { idempotencyKey: 'refund-notice-ref-1' });
      expect(email.send).not.toHaveBeenCalledWith('payment_receipt', expect.anything(), expect.anything(), expect.anything());
    });

    it('F-14: a first payment by an erased payer (in its checkouts\' expiry window) is refunded too, the payer told nothing', async () => {
      const { tx, prisma } = mr7Db(invoicePaid());
      tx.subscription.findUnique.mockResolvedValue({ ...SUB, supporter: { displayName: 'Utilisateur supprimé', deletedAt: new Date((1_765_000_000 - 60) * 1000) } });
      tx.payment.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: 'paid', amountCents: 1200, refundedCents: 0 });
      (prisma as unknown as { payment: { findUnique: jest.Mock } }).payment.findUnique.mockResolvedValue({
        kind: 'subscription', scope: 'project', scopeId: 'work-1', amountCents: 1200, payerId: 'acc-fan', payer: { email: 'x@deleted', displayName: 'Utilisateur supprimé', deletedAt: new Date() },
      });
      await runMr7(prisma);
      expect(tx.refund.create).toHaveBeenCalledWith({ data: expect.objectContaining({ reason: 'closed' }) });
      expect(queue.enqueue).toHaveBeenCalledWith('payouts', 'refund', { refundId: 'ref-1' }, expect.anything());
      expect(notifications.create).not.toHaveBeenCalled();
      expect(email.send).not.toHaveBeenCalled();
    });

    it('F-14: a donation to an erased creator\'s page is refunded in full, the creator never notified', async () => {
      const { tx, prisma } = mr7Db(donationPaid());
      tx.donation.findUnique.mockResolvedValue({ ...DONATION, scope: 'profile', scopeId: 'acc-gone' });
      tx.account.findUnique.mockResolvedValue({ deletedAt: new Date((1_765_000_000 - 60) * 1000) });
      tx.payment.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: 'paid', amountCents: 2000, refundedCents: 0 });
      await runMr7(prisma, 'evt_d1');
      expect(tx.payment.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'donation', refId: 'don-1', paymentIntentRef: 'pi_1', providerRef: 'pi_1' }), select: { id: true } });
      expect(tx.refund.create).toHaveBeenCalledWith({ data: expect.objectContaining({ reason: 'closed', amountCents: 2000 }) });
      expect(notifications.create).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'donation' }));
    });

    const refundEvent = (o: Record<string, unknown>) => ({ id: 'evt_r1', type: 'refund.updated', created: 1_766_000_000, data: { object: { id: 're_1', amount: 1200, payment_intent: 'pi_1', ...o } } });
    const OURS = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c';

    it('a refund of ours the provider made settles once: claimed, added to the payment, and the earning REVERSED against its own split version', async () => {
      const { tx, prisma } = mr7Db(refundEvent({ status: 'succeeded', metadata: { refundId: OURS } }));
      tx.refund.findUnique.mockResolvedValue({ id: OURS });
      tx.earning.findUniqueOrThrow.mockResolvedValue({
        id: 'earn-1', kind: 'subscription', scope: 'project', scopeId: 'work-1', currency: 'eur', subscriptionId: 'sub-1', donationId: null, tierId: 'tier-3', splitId: 'split-v1',
      });
      await runMr7(prisma, 'evt_r1');
      expect(tx.refund.update).toHaveBeenCalledWith({ where: { id: OURS }, data: { status: 'succeeded', providerRef: 're_1', settledAt: new Date(1_766_000_000 * 1000), creditNoteNumber: 42 } });
      expect(tx.$executeRaw.mock.calls[0][0].join('')).toMatch(/UPDATE "Payment" SET[\s\S]*"refundedCents"[\s\S]*'refunded' ELSE 'partially_refunded'/);
      expect(tx.earning.create).toHaveBeenCalledWith({
        data: {
          kind: 'subscription', scope: 'project', scopeId: 'work-1', amountCents: -1200, currency: 'eur', earnedAt: new Date(1_766_000_000 * 1000),
          providerRef: 're_1', subscriptionId: 'sub-1', donationId: null, tierId: 'tier-3', reason: 'refund', splitId: 'split-v1', reversesId: 'earn-1',
        },
      });
    });

    it('…already settled (the job did it): nothing is written twice', async () => {
      const { tx, prisma } = mr7Db(refundEvent({ status: 'succeeded', metadata: { refundId: OURS } }));
      tx.refund.findUnique.mockResolvedValue({ id: OURS });
      tx.$queryRaw.mockImplementation((sql: TemplateStringsArray) => Promise.resolve(sql.join('').includes('FROM "Refund"') ? [{ status: 'succeeded' }] : [{ value: 1 }]));
      await runMr7(prisma, 'evt_r1');
      expect(tx.refund.update).not.toHaveBeenCalled();
      expect(tx.$executeRaw).not.toHaveBeenCalled();
      expect(tx.earning.create).not.toHaveBeenCalled();
    });

    it('a refund made at the provider\'s dashboard is recorded against its payment (found by the provider payment) and settled the same way', async () => {
      const { tx, prisma } = mr7Db(refundEvent({ status: 'succeeded' }));
      tx.payment.findFirst.mockResolvedValue({ id: 'pay-1', earningId: 'earn-1', amountCents: 1200, refundedCents: 0 });
      tx.earning.findUniqueOrThrow.mockResolvedValue({ id: 'earn-1', kind: 'donation', scope: 'project', scopeId: 'work-1', currency: 'eur', subscriptionId: null, donationId: 'don-1', tierId: null, splitId: 'split-v1' });
      await runMr7(prisma, 'evt_r1');
      expect(tx.payment.findFirst).toHaveBeenCalledWith({ where: { paymentIntentRef: 'pi_1' }, select: { id: true, earningId: true, amountCents: true, refundedCents: true } });
      expect(tx.refund.create).toHaveBeenCalledWith({ data: { paymentId: 'pay-1', amountCents: 1200, reason: 'provider' }, select: { id: true } });
      expect(tx.earning.create).toHaveBeenCalledWith({ data: expect.objectContaining({ amountCents: -1200, reversesId: 'earn-1', reason: 'refund' }) });
    });

    it('a refund of ours the provider could not make is failed (for the staff) and its payer told; a pending one waits', async () => {
      const failed = mr7Db(refundEvent({ status: 'failed', metadata: { refundId: OURS } }));
      failed.tx.refund.findUnique.mockResolvedValue({ id: OURS });
      // After commit, the notice reads the refund (outside the transaction).
      Object.assign(failed.prisma, {
        refund: { findUnique: jest.fn().mockResolvedValue({ reason: 'admin', amountCents: 1200, payment: { id: 'pay-1', payerId: 'acc-fan', paidAt: new Date('2026-12-03T10:00:00Z'), createdAt: new Date(), payer: { email: 'theo@example.test', displayName: 'Théo', deletedAt: null } } }) },
      });
      await runMr7(failed.prisma, 'evt_r1');
      expect(failed.tx.refund.updateMany).toHaveBeenCalledWith({ where: { id: OURS, status: 'pending' }, data: { status: 'failed', failureCode: 'failed' } });
      expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'acc-fan', type: 'payment', message: expect.stringContaining("n'a pas pu être effectué") }));

      const pending = mr7Db(refundEvent({ status: 'pending', metadata: { refundId: OURS } }));
      pending.tx.refund.findUnique.mockResolvedValue({ id: OURS });
      await runMr7(pending.prisma, 'evt_r1');
      expect(pending.tx.refund.updateMany).not.toHaveBeenCalled();
    });

    const dispute = (type: string, status: string) => ({ id: 'evt_dp', type, created: 1_766_100_000, data: { object: { id: 'dp_1', amount: 1200, payment_intent: 'pi_1', status } } });
    const ORIGINAL = { id: 'earn-1', kind: 'subscription', scope: 'project', scopeId: 'work-1', currency: 'eur', subscriptionId: 'sub-1', donationId: null, tierId: 'tier-3', splitId: 'split-v1' };

    it('a dispute opened HOLDS the disputed amount from the payees: a reversal against the earning\'s split version', async () => {
      const { tx, prisma } = mr7Db(dispute('charge.dispute.created', 'needs_response'));
      tx.payment.findFirst.mockResolvedValue({ id: 'pay-1', earningId: 'earn-1', amountCents: 1200, refundedCents: 0 });
      tx.earning.findUniqueOrThrow.mockResolvedValue(ORIGINAL);
      await runMr7(prisma, 'evt_dp');
      expect(tx.earning.create).toHaveBeenCalledWith({ data: expect.objectContaining({ amountCents: -1200, providerRef: 'dp_1', reason: 'dispute', splitId: 'split-v1', reversesId: 'earn-1' }) });
      expect(tx.refund.create).not.toHaveBeenCalled();
      // AD-12: its worklist row, in the same transaction.
      expect(tx.dispute.createMany).toHaveBeenCalledWith({
        data: [expect.objectContaining({ paymentId: 'pay-1', pspDisputeId: 'dp_1', status: 'evidence_required', amountCents: 1200, resolvedAt: null })],
        skipDuplicates: true,
      });
    });

    it('…won: the hold is released (the reverse entry); lost: the payer\'s refund is recorded, the hold staying its reversal', async () => {
      const won = mr7Db(dispute('charge.dispute.closed', 'won'));
      won.tx.payment.findFirst.mockResolvedValue({ id: 'pay-1', earningId: 'earn-1', amountCents: 1200, refundedCents: 0 });
      won.tx.earning.findUnique.mockImplementation(async ({ where }: { where: { providerRef: string } }) => (where.providerRef === 'dp_1' ? { id: 'hold', amountCents: -1200 } : null));
      won.tx.earning.findUniqueOrThrow.mockResolvedValue(ORIGINAL);
      await runMr7(won.prisma, 'evt_dp');
      expect(won.tx.earning.create).toHaveBeenCalledWith({ data: expect.objectContaining({ amountCents: 1200, providerRef: 'dp_1_released', reason: 'dispute_release', reversesId: 'earn-1' }) });

      const lost = mr7Db(dispute('charge.dispute.closed', 'lost'));
      lost.tx.payment.findFirst.mockResolvedValue({ id: 'pay-1', earningId: 'earn-1', amountCents: 1200, refundedCents: 0 });
      lost.tx.earning.findUnique.mockResolvedValue({ id: 'hold', amountCents: -1200 });
      lost.tx.refund.findUniqueOrThrow.mockResolvedValue({ amountCents: 1200, reason: 'dispute_lost', paymentId: 'pay-1', payment: { earningId: 'earn-1' } });
      await runMr7(lost.prisma, 'evt_dp');
      expect(lost.tx.refund.create).toHaveBeenCalledWith({ data: { paymentId: 'pay-1', amountCents: 1200, reason: 'dispute_lost' }, select: { id: true } });
      expect(lost.tx.$executeRaw).toHaveBeenCalled(); // the payment counts it as refunded
      expect(lost.tx.earning.create).not.toHaveBeenCalled(); // the hold is the clawback: nothing reversed twice
    });
  });

  describe('MR-7 fix round 1: the provider payment is asked BEFORE the money transaction', () => {
    function hintedDb(payload: unknown) {
      const db = makeDb(payload);
      Object.assign(db.prisma, {
        paymentEvent: { findUnique: jest.fn().mockResolvedValue({ payload, processedAt: null }) },
        payment: { findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn().mockResolvedValue(null) },
      });
      return db;
    }
    const runWith = (prisma: unknown, provider: unknown, eventId: string) =>
      new StripeEventsProcessor(prisma as PrismaService, notifications as unknown as NotificationsService, { enqueue: jest.fn() } as never, provider as never, undefined, { send: jest.fn() } as never).process(
        { eventId },
        {} as Job,
      );

    it('invoice.paid: the invoice\'s payment intent is looked up first, then recorded on the Payment in the transaction', async () => {
      const { tx, prisma } = hintedDb(invoicePaid());
      const provider = { invoicePaymentIntent: jest.fn().mockResolvedValue('pi_inv_1'), paymentIntentInvoice: jest.fn() };
      await runWith(prisma, provider, 'evt_1');
      expect(provider.invoicePaymentIntent).toHaveBeenCalledWith('in_1');
      expect(provider.invoicePaymentIntent.mock.invocationCallOrder[0]).toBeLessThan(prisma.$transaction.mock.invocationCallOrder[0]);
      expect(tx.payment.create).toHaveBeenCalledWith({ data: expect.objectContaining({ paymentIntentRef: 'pi_inv_1' }), select: { id: true } });
    });

    it('a provider outage on that lookup rejects (the queue retries) and writes nothing', async () => {
      const { tx, prisma } = hintedDb(invoicePaid());
      const provider = { invoicePaymentIntent: jest.fn().mockRejectedValue(new Error('ECONNRESET')), paymentIntentInvoice: jest.fn() };
      await expect(runWith(prisma, provider, 'evt_1')).rejects.toThrow('ECONNRESET');
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(tx.earning.create).not.toHaveBeenCalled();
    });

    it('a dispute or a dashboard refund on a provider payment no Payment is linked to: its invoice is resolved first; ours and linked ones need nothing', async () => {
      const dispute = { id: 'evt_dp', type: 'charge.dispute.created', created: 1_766_100_000, data: { object: { id: 'dp_1', amount: 1200, payment_intent: 'pi_9', status: 'needs_response' } } };
      const unlinked = hintedDb(dispute);
      const provider = { invoicePaymentIntent: jest.fn(), paymentIntentInvoice: jest.fn().mockResolvedValue('in_9') };
      await runWith(unlinked.prisma, provider, 'evt_dp');
      expect(provider.paymentIntentInvoice).toHaveBeenCalledWith('pi_9');
      expect(unlinked.tx.payment.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { providerRef: 'in_9' } }));

      const linked = hintedDb(dispute);
      (linked.prisma as unknown as { payment: { findFirst: jest.Mock } }).payment.findFirst.mockResolvedValue({ id: 'pay-1' });
      provider.paymentIntentInvoice.mockClear();
      await runWith(linked.prisma, provider, 'evt_dp');
      expect(provider.paymentIntentInvoice).not.toHaveBeenCalled();

      const ours = hintedDb({ id: 'evt_r', type: 'refund.updated', created: 1, data: { object: { id: 're_1', amount: 5, status: 'succeeded', payment_intent: 'pi_9', metadata: { refundId: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c' } } } });
      await runWith(ours.prisma, provider, 'evt_r');
      expect(provider.paymentIntentInvoice).not.toHaveBeenCalled();
    });
  });
});
