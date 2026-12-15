import { PayoutsProcessor } from './payouts.processor';
import { RECONCILE_JOB } from '../../payments/payouts';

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
