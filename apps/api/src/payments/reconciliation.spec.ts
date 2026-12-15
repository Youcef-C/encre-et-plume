/**
 * MR-6 carry: the daily reconciliation compares the ledger with the provider's own record of yesterday's
 * money (our charges, our payout transfers) and alerts on drift through an F-9 metric and an ids-only log.
 * It never corrects money.
 */
import { Logger } from '@nestjs/common';
import { reconcile, DRIFT_KINDS } from './reconciliation';

const NOW = new Date('2026-06-15T05:00:00Z');
const FROM = new Date('2026-06-14T00:00:00Z');
const TO = new Date('2026-06-15T00:00:00Z');
const at = (iso: string) => new Date(iso);

function setup() {
  const provider = {
    moneyBetween: jest.fn().mockResolvedValue({
      charges: [
        { ref: 'in_ok', amountCents: 1200, at: at('2026-06-14T10:00:00Z') },
        { ref: 'in_missing', amountCents: 500, at: at('2026-06-14T11:00:00Z') }, // the webhook never landed
        { ref: 'in_diff', amountCents: 900, at: at('2026-06-14T12:00:00Z') },
        { ref: 'in_margin', amountCents: 300, at: at('2026-06-13T23:30:00Z') }, // the margin: another day's
      ],
      transfers: [
        { ref: 'tr_ok', amountCents: 905, at: at('2026-06-14T06:00:00Z'), payoutId: 'po-1' },
        { ref: 'tr_lost', amountCents: 300, at: at('2026-06-14T06:00:00Z'), payoutId: 'po-2' },
        { ref: 'tr_diff', amountCents: 100, at: at('2026-06-14T06:00:00Z'), payoutId: 'po-3' },
        { ref: 'tr_other', amountCents: 50, at: at('2026-06-14T06:00:00Z'), payoutId: null }, // not a payout of ours
      ],
      // MR-7: every refund the provider made (ours, or one at its dashboard).
      refunds: [
        { ref: 're_ok', amountCents: 500, at: at('2026-06-14T09:00:00Z') },
        { ref: 're_dashboard', amountCents: 700, at: at('2026-06-14T09:30:00Z') }, // its payment was never matched
        { ref: 're_diff', amountCents: 400, at: at('2026-06-14T10:00:00Z') },
      ],
      // MR-7 fix round 1: dispute movements on charges of ours (withdrawn: held here; reinstated: released here).
      disputes: [
        { ref: 'dp_held', amountCents: -1200, at: at('2026-06-14T13:00:00Z') },
        { ref: 'dp_lost', amountCents: -500, at: at('2026-06-14T13:30:00Z') }, // the event never landed: nothing held
        { ref: 'dp_won', amountCents: 800, at: at('2026-06-14T14:00:00Z') }, // reinstated, but never released here
      ],
    }),
  };
  const prisma = {
    earning: {
      findMany: jest.fn().mockImplementation(({ where }: { where: { providerRef: { in: string[] } } }) =>
        Promise.resolve(
          where.providerRef.in.includes('dp_held')
            ? [{ providerRef: 'dp_held', amountCents: -1200 }]
            : [{ providerRef: 'in_ok', amountCents: 1200 }, { providerRef: 'in_diff', amountCents: 800 }],
        ),
      ),
    },
    payout: {
      findMany: jest.fn().mockImplementation(({ where }: { where: { providerRef?: unknown; status?: string } }) =>
        Promise.resolve(
          where.providerRef
            ? [{ providerRef: 'tr_ok', netCents: 905, status: 'paid' }, { providerRef: 'tr_diff', netCents: 90, status: 'paid' }]
            : [{ id: 'po-1', providerRef: 'tr_ok' }, { id: 'po-9', providerRef: 'tr_ghost' }], // paid yesterday, by us
        ),
      ),
    },
    paymentEvent: { count: jest.fn().mockResolvedValue(2) },
    refund: { findMany: jest.fn().mockResolvedValue([{ providerRef: 're_ok', amountCents: 500, status: 'succeeded' }, { providerRef: 're_diff', amountCents: 300, status: 'succeeded' }]) },
    // Fix round 1: tier tags of the subscriptions that changed tier in the last 7 days.
    subscription: { findMany: jest.fn().mockResolvedValue([]) },
  };
  Object.assign(prisma.payout, { count: jest.fn().mockResolvedValue(0) });
  const metrics = { setReconciliationDrift: jest.fn() };
  return { provider, prisma, metrics };
}

describe('reconciliation (daily, yesterday UTC)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('asks the provider for yesterday with an hour of margin each side, and counts every kind of drift', async () => {
    const { provider, prisma, metrics } = setup();
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const drift = await reconcile(prisma as never, provider as never, metrics as never, NOW);
    expect(provider.moneyBetween).toHaveBeenCalledWith(new Date(FROM.getTime() - 3_600_000), new Date(TO.getTime() + 3_600_000));
    expect(drift).toEqual({
      earning_missing: 1, // in_missing: money the provider took that the ledger never recorded
      earning_amount: 1, // in_diff: 900 taken, 800 recorded
      payout_missing: 1, // tr_lost: a transfer for a payout the ledger does not show paid
      payout_amount: 1, // tr_diff: 100 transferred, 90 recorded
      payout_unknown: 1, // po-9: paid in the ledger, no such transfer at the provider
      event_unapplied: 2, // provider events stored for over an hour, never applied
      payout_unsettled: 0, // payouts in flight for over two hours
      tier_tag: 0, // provider subscriptions tagged with another tier than the row bills next
      refund_missing: 1, // re_dashboard: money back to a payer that the ledger never recorded (no clawback either)
      refund_amount: 1, // re_diff: 400 refunded, 300 recorded
      dispute_missing: 2, // dp_lost withdrawn with no hold here; dp_won reinstated with no release here
    });
    expect(prisma.earning.findMany).toHaveBeenCalledWith({ where: { providerRef: { in: ['dp_held', 'dp_lost', 'dp_won_released'] } }, select: { providerRef: true, amountCents: true } });
    expect(prisma.refund.findMany).toHaveBeenCalledWith({ where: { providerRef: { in: ['re_ok', 're_dashboard', 're_diff'] } }, select: { providerRef: true, amountCents: true, status: true } });
    // The ledger keys: the provider refs in the window only (the margin's charge is another day's).
    expect(prisma.earning.findMany).toHaveBeenCalledWith({ where: { providerRef: { in: ['in_ok', 'in_missing', 'in_diff'] } }, select: { providerRef: true, amountCents: true } });
    expect(prisma.payout.findMany).toHaveBeenCalledWith({ where: { status: 'paid', paidAt: { gte: FROM, lt: TO } }, select: { id: true, providerRef: true } });
    for (const kind of DRIFT_KINDS) expect(metrics.setReconciliationDrift).toHaveBeenCalledWith(kind, drift![kind]);
    // An actionable alert line: ids only, never a name, an e-mail or an IBAN.
    const line = error.mock.calls[0][0] as string;
    expect(line).toMatch(/reconciliation drift 2026-06-14/);
    expect(line).toContain('in_missing');
    expect(line).toContain('po-9');
    error.mockRestore();
  });

  it('never corrects money: it only reads', async () => {
    const { provider, prisma, metrics } = setup();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await reconcile(prisma as never, provider as never, metrics as never, NOW);
    const writes = Object.values(prisma).flatMap((model) => Object.keys(model)).filter((op) => !['findMany', 'count'].includes(op));
    expect(writes).toEqual([]);
  });

  it('no drift: every gauge back to 0, no alert', async () => {
    const { provider, prisma, metrics } = setup();
    provider.moneyBetween.mockResolvedValue({ charges: [{ ref: 'in_ok', amountCents: 1200, at: at('2026-06-14T10:00:00Z') }], transfers: [], refunds: [], disputes: [] });
    prisma.earning.findMany.mockResolvedValue([{ providerRef: 'in_ok', amountCents: 1200 }]);
    prisma.payout.findMany.mockResolvedValue([]);
    prisma.paymentEvent.count.mockResolvedValue(0);
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const drift = await reconcile(prisma as never, provider as never, metrics as never, NOW);
    expect(Object.values(drift!).every((n) => n === 0)).toBe(true);
    expect(metrics.setReconciliationDrift).toHaveBeenCalledTimes(DRIFT_KINDS.length);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('the fake keeps no ledger of its own: nothing to compare, nothing reported', async () => {
    const { provider, prisma, metrics } = setup();
    provider.moneyBetween.mockResolvedValue(null);
    await expect(reconcile(prisma as never, provider as never, metrics as never, NOW)).resolves.toBeNull();
    expect(metrics.setReconciliationDrift).not.toHaveBeenCalled();
    expect(prisma.earning.findMany).not.toHaveBeenCalled();
  });

  it('fix round 1: a provider tier tag that disagrees with the row (a lost retag) is counted and its retag queued; the result is kept for every instance\'s /metrics', async () => {
    const { provider, prisma, metrics } = setup();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    prisma.subscription.findMany.mockResolvedValue([
      { id: 'sub-ok', providerRef: 'sub_ok', tierId: 'tier-1', nextTierId: null },
      { id: 'sub-stale', providerRef: 'sub_stale', tierId: 'tier-4', nextTierId: null },
      { id: 'sub-down', providerRef: 'sub_down', tierId: 'tier-4', nextTierId: 'tier-2' },
    ]);
    Object.assign(provider, { subscriptionTierTag: jest.fn((ref: string) => Promise.resolve({ sub_ok: 'tier-1', sub_stale: 'tier-1', sub_down: 'tier-2' }[ref] ?? null)) });
    const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const redis = { set: jest.fn().mockResolvedValue(undefined) };
    const drift = await reconcile(prisma as never, provider as never, metrics as never, NOW, { queue: queue as never, redis: redis as never });
    expect(drift!.tier_tag).toBe(1);
    // Changed tier in the last 7 days: an upgrade's charge, or a downgrade scheduled.
    expect(prisma.subscription.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ providerRef: { not: null } }) }));
    expect(queue.enqueue).toHaveBeenCalledWith('stripe-events', 'subscription-retag', { subscriptionId: 'sub-stale' }, expect.objectContaining({ idempotencyKey: 'retag-recon-sub-stale-2026-06-15' }));
    // Kept in Redis with the run's time: the gauge any instance exposes is this run's.
    const [key, value] = redis.set.mock.calls[0];
    expect(key).toBe('reconciliation:last');
    // AD-12: with up to 10 ids per kind found, for the « Transactions » view (ids only, no personal data).
    expect(JSON.parse(value)).toEqual({ at: NOW.toISOString(), drift, ids: expect.objectContaining({ tier_tag: ['sub-stale'], earning_missing: ['in_missing'] }) });
  });

  it('fix round 1: payouts still in flight two hours later are counted (the re-drive stops after 7 days)', async () => {
    const { provider, prisma, metrics } = setup();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    (prisma.payout as unknown as { count: jest.Mock }).count.mockResolvedValue(3);
    const drift = await reconcile(prisma as never, provider as never, metrics as never, NOW);
    expect(drift!.payout_unsettled).toBe(3);
    expect((prisma.payout as unknown as { count: jest.Mock }).count).toHaveBeenCalledWith({ where: { status: 'processing', requestedAt: { lt: new Date(NOW.getTime() - 2 * 3_600_000) } } });
  });
});
