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
    }),
  };
  const prisma = {
    earning: { findMany: jest.fn().mockResolvedValue([{ providerRef: 'in_ok', amountCents: 1200 }, { providerRef: 'in_diff', amountCents: 800 }]) },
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
  };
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
    });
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
    provider.moneyBetween.mockResolvedValue({ charges: [{ ref: 'in_ok', amountCents: 1200, at: at('2026-06-14T10:00:00Z') }], transfers: [] });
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
});
