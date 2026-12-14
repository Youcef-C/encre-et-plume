import { hasAccess, heldSubscription, isActiveSupporter, isRecurring } from './entitlement';

describe('entitlement: the two predicates of « a subscriber » (one module)', () => {
  it('hasAccess = what was paid still runs, whatever the status since (active, failing, cancelled)', () => {
    const rule = hasAccess();
    expect(rule.status).toEqual({ in: ['active', 'past_due', 'cancelled'] });
    expect(rule.currentPeriodEnd.gt.getTime()).toBeGreaterThanOrEqual(Date.now() - 5);
  });

  it('isRecurring = it renews: active (not cancelled, not failing) and its period running', () => {
    const rule = isRecurring();
    expect(rule.status).toBe('active');
    expect(rule.currentPeriodEnd.gt.getTime()).toBeGreaterThanOrEqual(Date.now() - 5);
  });

  it('a cancelled supporter keeps premium access until the end of the paid period (chapter access uses hasAccess)', async () => {
    const db = { subscription: { count: jest.fn().mockResolvedValue(1) } };
    await expect(isActiveSupporter(db as never, 'acc-fan', 'project', 'work-1')).resolves.toBe(true);
    expect(db.subscription.count).toHaveBeenCalledWith({
      where: { supporterId: 'acc-fan', scope: 'project', scopeId: 'work-1', status: { in: ['active', 'past_due', 'cancelled'] }, currentPeriodEnd: { gt: expect.any(Date) } },
    });
  });

  it('a held subscription (no second checkout beside it): open, renewing, failing, or cancelled while it runs', () => {
    expect(heldSubscription()).toEqual({
      OR: [{ status: { in: ['pending', 'active', 'past_due'] } }, { status: 'cancelled', currentPeriodEnd: { gt: expect.any(Date) } }],
    });
  });
});
