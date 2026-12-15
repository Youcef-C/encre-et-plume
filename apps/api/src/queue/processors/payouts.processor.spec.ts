import { Logger } from '@nestjs/common';
import { PayoutsProcessor } from './payouts.processor';
import { PAYOUT_JOB, RECONCILE_JOB } from '../../payments/payouts';
import { PayoutRejectedError } from '../../payments/payment-provider';

describe('PayoutsProcessor', () => {
  it('targets the payouts queue', () => {
    expect(new PayoutsProcessor({} as never, {} as never, {} as never, {} as never).queue).toBe('payouts');
  });

  it('the daily job reconciles through the provider and reports to the F-9 gauge', async () => {
    const provider = { moneyBetween: jest.fn().mockResolvedValue({ charges: [], transfers: [] }) };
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
});

describe('PayoutsProcessor — the transfer tells the creator (F-16, mandatory money e-mails)', () => {
  const PAYOUT = { id: 'po-1', creatorId: 'acc-aya', status: 'processing', destinationRef: 'acct_1', netCents: 11240 };
  const make = (payOut: jest.Mock) => {
    const tx = { payout: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) }, payoutItem: { deleteMany: jest.fn().mockResolvedValue({ count: 2 }) } };
    const prisma = {
      payout: { findUnique: jest.fn().mockResolvedValue(PAYOUT), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const redis = { setNx: jest.fn().mockResolvedValue(true), delIfEquals: jest.fn().mockResolvedValue(undefined) };
    const email = { sendToAccount: jest.fn().mockResolvedValue(undefined) };
    const processor = new PayoutsProcessor(prisma as never, {} as never, { payOut } as never, redis as never, undefined, email as never);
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
