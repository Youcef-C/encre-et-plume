import { RENEWAL_GRACE_MS, hasAccess, heldSubscription, isActiveSupporter, isRecurring, rowHasAccess } from './entitlement';

const HOUR = 3600 * 1000;

describe('entitlement: the two predicates of « a subscriber » (one module)', () => {
  it('hasAccess = what was paid still runs, whatever the status since; a RENEWING one keeps a short grace past its period end', () => {
    const before = Date.now();
    const [paid, renewing] = hasAccess().OR;
    expect(paid.status).toEqual({ in: ['active', 'past_due', 'cancelled'] });
    expect(paid.currentPeriodEnd.gt.getTime()).toBeGreaterThanOrEqual(before);
    expect(renewing.status).toBe('active');
    expect(before - renewing.currentPeriodEnd.gt.getTime()).toBeGreaterThanOrEqual(RENEWAL_GRACE_MS - 50);
    expect(RENEWAL_GRACE_MS).toBe(2 * HOUR);
  });

  it('the renewal grace: chapters stay open while the provider finalises the renewal, never for a cancel or a failed renewal', () => {
    const now = Date.now();
    const ended = (msAgo: number) => new Date(now - msAgo);
    expect(rowHasAccess({ status: 'active', currentPeriodEnd: ended(HOUR) }, now)).toBe(true); // renewal in flight
    expect(rowHasAccess({ status: 'active', currentPeriodEnd: ended(3 * HOUR) }, now)).toBe(false); // it never came
    expect(rowHasAccess({ status: 'cancelled', currentPeriodEnd: ended(HOUR) }, now)).toBe(false);
    expect(rowHasAccess({ status: 'past_due', currentPeriodEnd: ended(HOUR) }, now)).toBe(false);
    expect(rowHasAccess({ status: 'cancelled', currentPeriodEnd: ended(-HOUR) }, now)).toBe(true); // a cancel runs to its end
    expect(rowHasAccess({ status: 'pending', currentPeriodEnd: ended(-HOUR) }, now)).toBe(false);
  });

  it('isRecurring = it renews: active (not cancelled, not failing), its period running (same grace)', () => {
    const rule = isRecurring();
    expect(rule.status).toBe('active');
    expect(Date.now() - rule.currentPeriodEnd.gt.getTime()).toBeGreaterThanOrEqual(RENEWAL_GRACE_MS - 50);
  });

  it('chapter access goes through hasAccess (a cancelled supporter reads until the end of the paid period)', async () => {
    const db = { subscription: { count: jest.fn().mockResolvedValue(1) } };
    await expect(isActiveSupporter(db as never, 'acc-fan', 'project', 'work-1')).resolves.toBe(true);
    expect(db.subscription.count).toHaveBeenCalledWith({
      where: {
        supporterId: 'acc-fan',
        scope: 'project',
        scopeId: 'work-1',
        OR: [
          { status: { in: ['active', 'past_due', 'cancelled'] }, currentPeriodEnd: { gt: expect.any(Date) } },
          { status: 'active', currentPeriodEnd: { gt: expect.any(Date) } },
        ],
      },
    });
  });

  it('a held subscription (no second checkout beside it): open, renewing, failing, or cancelled while it runs', () => {
    expect(heldSubscription()).toEqual({
      OR: [{ status: { in: ['pending', 'active', 'past_due'] } }, { status: 'cancelled', currentPeriodEnd: { gt: expect.any(Date) } }],
    });
  });
});
