import { Logger } from '@nestjs/common';
import { PayoutsProcessor } from './payouts.processor';
import { PAYOUT_JOB, RECONCILE_JOB } from '../../payments/payouts';
import { REFUND_JOB } from '../../payments/refunds';
import { ERASED_BALANCE_FORFEIT_JOB } from '../../payments/erased-balance';
import { PayoutRejectedError, RefundRejectedError } from '../../payments/payment-provider';

describe('PayoutsProcessor', () => {
  it('targets the payouts queue', () => {
    expect(new PayoutsProcessor({} as never, {} as never, {} as never, {} as never).queue).toBe('payouts');
  });

  it('the daily job reconciles through the provider and reports to the F-9 gauge', async () => {
    const provider = { moneyBetween: jest.fn().mockResolvedValue({ charges: [], transfers: [], refunds: [], disputes: [] }) };
    const prisma = {
      earning: { findMany: jest.fn() },
      payout: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      paymentEvent: { count: jest.fn().mockResolvedValue(0) },
      subscription: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const metrics = { setReconciliationDrift: jest.fn() };
    const redis = { set: jest.fn().mockResolvedValue(undefined) };
    await new PayoutsProcessor(prisma as never, {} as never, provider as never, redis as never, metrics as never).process({}, { name: RECONCILE_JOB } as never);
    expect(provider.moneyBetween).toHaveBeenCalledTimes(1);
    expect(metrics.setReconciliationDrift).toHaveBeenCalledWith('payout_unknown', 0);
    expect(redis.set).toHaveBeenCalledWith('reconciliation:last', expect.any(String), 'EX', expect.any(Number)); // every instance's /metrics
  });

  it('MR-6 × F-14: the daily job moves the old unpaid balances of erased accounts to the platform (paged)', async () => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([]), $transaction: jest.fn() };
    await new PayoutsProcessor(prisma as never, {} as never, {} as never, {} as never).process({}, { name: ERASED_BALANCE_FORFEIT_JOB } as never);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1); // the first candidates page: none
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  describe('MR-7: the refund job', () => {
    const pending = { id: 'ref-1', status: 'pending', reason: 'request', paymentId: 'pay-1', amountCents: 500, payment: { kind: 'donation', refId: 'don-1', providerRef: 'pi_1', paymentIntentRef: 'pi_1' } };
    function db(row: unknown = pending) {
      const tx = {
        refund: {
          update: jest.fn().mockResolvedValue({}),
          findUniqueOrThrow: jest.fn().mockResolvedValue({ amountCents: 500, reason: 'request', paymentId: 'pay-1', payment: { earningId: null } }),
        },
        // The refund's claim (still pending), then its credit note's number.
        $queryRaw: jest.fn().mockImplementation((sql: TemplateStringsArray) => Promise.resolve(sql.join('').includes('FROM "Refund"') ? [{ status: 'pending' }] : [{ value: 7 }])),
        $executeRaw: jest.fn().mockResolvedValue(1),
      };
      return {
        tx,
        prisma: {
          refund: { findUnique: jest.fn().mockResolvedValue(row), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
          payment: { updateMany: jest.fn() },
          subscription: { findUnique: jest.fn().mockResolvedValue({ providerRef: 'sub_stripe_1' }) },
          $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
        },
      };
    }
    const redis = () => ({ setNx: jest.fn().mockResolvedValue(true), delIfEquals: jest.fn().mockResolvedValue(undefined) });
    const run = (prisma: unknown, provider: unknown, r = redis()) =>
      new PayoutsProcessor(prisma as never, {} as never, provider as never, r as never).process({ refundId: 'ref-1' } as never, { name: REFUND_JOB } as never);

    it('asks the provider under a Redis mutex (no transaction open across the call), then settles in ONE transaction', async () => {
      const { tx, prisma } = db();
      const provider = { refund: jest.fn().mockResolvedValue({ ref: 're_1', status: 'succeeded', paymentIntentRef: 'pi_1' }) };
      const r = redis();
      await run(prisma, provider, r);
      expect(r.setNx).toHaveBeenCalledWith('refund:ref-1', expect.any(String), 120);
      expect(provider.refund).toHaveBeenCalledWith({ refundId: 'ref-1', paymentRef: 'pi_1', paymentIntentRef: 'pi_1', amountCents: 500 });
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(tx.refund.update).toHaveBeenCalledWith({ where: { id: 'ref-1' }, data: { status: 'succeeded', providerRef: 're_1', settledAt: expect.any(Date), creditNoteNumber: 7 } });
      expect(r.delIfEquals).toHaveBeenCalled();
    });

    it('a refund the provider will never make is failed for the staff, not retried; the payer it was promised to is told', async () => {
      const { prisma } = db();
      Object.assign(prisma.refund, {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce(pending)
          .mockResolvedValueOnce({ reason: 'request', amountCents: 500, payment: { id: 'pay-1', payerId: 'acc-fan', paidAt: new Date('2026-12-03T10:00:00Z'), createdAt: new Date(), payer: { email: 'lea@example.test', displayName: 'Léa', deletedAt: null } } }),
      });
      const provider = { refund: jest.fn().mockRejectedValue(new RefundRejectedError('already refunded', 'charge_already_refunded')) };
      const notifications = { create: jest.fn().mockResolvedValue(null) };
      const email = { send: jest.fn().mockResolvedValue(undefined) };
      await new PayoutsProcessor(prisma as never, {} as never, provider as never, redis() as never, undefined, notifications as never, email as never).process({ refundId: 'ref-1' } as never, { name: REFUND_JOB } as never);
      expect(prisma.refund.updateMany).toHaveBeenCalledWith({ where: { id: 'ref-1', status: 'pending' }, data: { status: 'failed', failureCode: 'charge_already_refunded' } });
      expect(prisma.$transaction).not.toHaveBeenCalled();
      const message = "Le remboursement de 5,00 € de votre paiement du 3 décembre 2026 n'a pas pu être effectué : l'équipe Encre & Plume reprend contact avec vous.";
      expect(notifications.create).toHaveBeenCalledWith({ recipientId: 'acc-fan', type: 'payment', refId: 'pay-1', message });
      expect(email.send).toHaveBeenCalledWith('refund_update', 'lea@example.test', { displayName: 'Léa', notice: message }, { idempotencyKey: 'refund-failed-ref-1' });
    });

    it('a provider outage rejects (the queue retries); the mutex taken elsewhere rejects too', async () => {
      const { prisma } = db();
      await expect(run(prisma, { refund: jest.fn().mockRejectedValue(new Error('ECONNRESET')) })).rejects.toThrow('ECONNRESET');
      const busy = redis();
      busy.setNx.mockResolvedValue(false);
      await expect(run(prisma, { refund: jest.fn() }, busy)).rejects.toThrow('refund ref-1 is being made elsewhere');
    });

    it('a pending refund at the provider keeps its reference, for its refund.updated event to settle', async () => {
      const { prisma } = db();
      await run(prisma, { refund: jest.fn().mockResolvedValue({ ref: 're_2', status: 'pending', paymentIntentRef: 'pi_1' }) });
      expect(prisma.refund.updateMany).toHaveBeenCalledWith({ where: { id: 'ref-1', status: 'pending' }, data: { providerRef: 're_2' } });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('a « closed » refund of a subscription also ends it at the provider (idempotent), so a lost cancel is redone with it', async () => {
      const { prisma } = db({ ...pending, reason: 'closed', payment: { kind: 'subscription', refId: 'sub-1', providerRef: 'in_1', paymentIntentRef: null } });
      const provider = { cancelSubscription: jest.fn().mockResolvedValue(undefined), refund: jest.fn().mockResolvedValue({ ref: 're_3', status: 'succeeded', paymentIntentRef: 'pi_9' }) };
      await run(prisma, provider);
      expect(provider.cancelSubscription).toHaveBeenCalledWith('sub_stripe_1', { atPeriodEnd: false });
      expect(prisma.payment.updateMany).toHaveBeenCalledWith({ where: { id: 'pay-1', paymentIntentRef: null }, data: { paymentIntentRef: 'pi_9' } });
    });

    it('already settled or failed: nothing is asked again', async () => {
      const { prisma } = db({ ...pending, status: 'succeeded' });
      const provider = { refund: jest.fn() };
      await run(prisma, provider);
      expect(provider.refund).not.toHaveBeenCalled();
    });
  });
});

describe('PayoutsProcessor — the transfer tells the creator (F-16, mandatory money e-mails)', () => {
  const PAYOUT = { id: 'po-1', creatorId: 'acc-aya', status: 'processing', destinationRef: 'acct_1', netCents: 11240 };
  const make = (payOut: jest.Mock) => {
    const tx = { payout: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) }, payoutItem: { deleteMany: jest.fn().mockResolvedValue({ count: 2 }) } };
    const prisma = {
      // AD-12: the park is a guarded update that matches only a frozen creator; none is frozen here.
      payout: { findUnique: jest.fn().mockResolvedValue(PAYOUT), updateMany: jest.fn(({ where }: { where: { creator?: unknown } }) => Promise.resolve({ count: where.creator ? 0 : 1 })) },
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const redis = { setNx: jest.fn().mockResolvedValue(true), delIfEquals: jest.fn().mockResolvedValue(undefined) };
    const email = { sendToAccount: jest.fn().mockResolvedValue(undefined) };
    const processor = new PayoutsProcessor(prisma as never, {} as never, { payOut } as never, redis as never, undefined, undefined, email as never); // MR-7 put notifications before email
    return { prisma, email, processor, tx };
  };

  it('paid: payout_sent with the net amount, keyed by the payout (a retry never sends it twice)', async () => {
    const { processor, email } = make(jest.fn().mockResolvedValue({ ref: 'tr_1' }));
    await processor.process({ payoutId: 'po-1' }, { name: PAYOUT_JOB } as never);
    expect(email.sendToAccount).toHaveBeenCalledWith('payout_sent', 'acc-aya', { amount: '112,40 €', url: 'http://localhost:3000/revenus/versements' }, { idempotencyKey: 'payout-sent-po-1' });
  });

  it('already paid by another run (the guarded update matched nothing): no second e-mail', async () => {
    const { processor, email, prisma } = make(jest.fn().mockResolvedValue({ ref: 'tr_1' }));
    prisma.payout.updateMany.mockResolvedValue({ count: 0 });
    await processor.process({ payoutId: 'po-1' }, { name: PAYOUT_JOB } as never);
    expect(email.sendToAccount).not.toHaveBeenCalled();
  });

  it('refused for good: payout_failed says the money is back in the balance', async () => {
    const { processor, email } = make(jest.fn().mockRejectedValue(new PayoutRejectedError('account closed')));
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await processor.process({ payoutId: 'po-1' }, { name: PAYOUT_JOB } as never);
    expect(email.sendToAccount).toHaveBeenCalledWith(
      'payout_failed',
      'acc-aya',
      {
        notice: "Le versement de 112,40 € n'a pas pu être effectué : la somme est de retour dans votre solde. Vérifiez vos coordonnées de versement dans Revenus, onglet Versements.",
        url: 'http://localhost:3000/revenus/versements',
      },
      { idempotencyKey: 'payout-failed-po-1' },
    );
  });

  it('an e-mail failure never fails the job once the money state is written', async () => {
    const { processor, email } = make(jest.fn().mockResolvedValue({ ref: 'tr_1' }));
    email.sendToAccount.mockRejectedValue(new Error('redis down'));
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await expect(processor.process({ payoutId: 'po-1' }, { name: PAYOUT_JOB } as never)).resolves.toBeUndefined();
  });
});
