import { endLapsedSubscriptions, isActiveSupporter, liveSubscription } from './entitlement';

describe('entitlement (the ONE live-subscription rule)', () => {
  it('MR-4: live = paid period still running, whether it renews (active), failed to renew (past_due) or was cancelled', () => {
    const now = Date.now();
    const rule = liveSubscription();
    expect(rule.status).toEqual({ in: ['active', 'past_due', 'cancelled'] });
    expect(rule.currentPeriodEnd.gt.getTime()).toBeGreaterThanOrEqual(now);
  });

  it('a cancelled supporter keeps premium access until the end of the paid period', async () => {
    const db = { subscription: { count: jest.fn().mockResolvedValue(1) } };
    await expect(isActiveSupporter(db as never, 'acc-fan', 'project', 'work-1')).resolves.toBe(true);
    expect(db.subscription.count).toHaveBeenCalledWith({
      where: { supporterId: 'acc-fan', scope: 'project', scopeId: 'work-1', status: { in: ['active', 'past_due', 'cancelled'] }, currentPeriodEnd: { gt: expect.any(Date) } },
    });
  });

  it('the fake provider never renews: a lapsed renewing subscription is ended (cancelled), within the caller\'s filter', async () => {
    const db = { subscription: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) } };
    await expect(endLapsedSubscriptions(db as never, { supporterId: 'acc-fan' })).resolves.toBe(2);
    expect(db.subscription.updateMany).toHaveBeenCalledWith({
      where: { supporterId: 'acc-fan', status: { in: ['active', 'past_due'] }, currentPeriodEnd: { lte: expect.any(Date) } },
      data: { status: 'cancelled', cancelledAt: expect.any(Date) },
    });
  });
});
