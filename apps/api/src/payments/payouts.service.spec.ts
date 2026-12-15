/** AD-12 round 2: the « Solde disponible » reason when the balance reaches the minimum but would pay nothing. */
import { PayoutsService } from './payouts.service';

const DAY = 86_400_000;
function serviceWith(shares: { earningId: string | null; adjustmentId: string | null; cents: number; earnedAt: Date }[]) {
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue(shares),
    payoutMethod: { findUnique: jest.fn().mockResolvedValue({ verified: true }) },
    payout: { count: jest.fn().mockResolvedValue(0) },
    payoutFreeze: { count: jest.fn().mockResolvedValue(0) },
  };
  return new PayoutsService(prisma as never, {} as never, {} as never, {} as never);
}

describe('PayoutsService.balance (AD-12 round 2)', () => {
  it('a balance over the minimum whose net is not positive (a large negative adjustment) says so, never « disponible »', async () => {
    const old = new Date(Date.now() - 30 * DAY);
    // 200 € of revenue (net 180,80 €) and a −190 € correction: 10 € of balance, a net of −9,20 €.
    const b = await serviceWith([
      { earningId: 'e1', adjustmentId: null, cents: 20_000, earnedAt: old },
      { earningId: null, adjustmentId: 'a1', cents: -19_000, earnedAt: new Date() },
    ]).balance('acc-1');
    expect(b.availableCents).toBe(1000);
    expect(b.breakdown.netCents).toBe(-920);
    expect(b.blocked).toBe('no_net');
  });

  it('a positive net over the minimum is withdrawable', async () => {
    const b = await serviceWith([{ earningId: 'e1', adjustmentId: null, cents: 1500, earnedAt: new Date(Date.now() - 30 * DAY) }]).balance('acc-1');
    expect(b.blocked).toBeNull();
  });
});
