/**
 * MR-6 « Versements »: the pure rules shared by the API and the web (fees, IBAN, labels, schedule), and the
 * F-14 × CS-10 pro rata redistribution of an erased member's share.
 */
import {
  PAYOUT_COMMISSION_PCT,
  PAYOUT_VAT_PCT,
  isValidIban,
  maskIban,
  nextPayoutDate,
  normalizeIban,
  payoutBreakdown,
  payoutPeriodLabel,
} from '@encre-et-plume/shared';
import { redistributeShare } from './ledger';

describe('MR-6 fees: net = gross − 8 % commission − VAT on the commission', () => {
  it('the drawn rates', () => {
    expect(PAYOUT_COMMISSION_PCT).toBe(8);
    expect(PAYOUT_VAT_PCT).toBe(20);
  });

  it('cents, never floats; the parts always add back up to the gross', () => {
    expect(payoutBreakdown(124_000)).toEqual({ grossCents: 124_000, commissionCents: 9920, vatCents: 1984, adjustmentCents: 0, netCents: 112_096 });
    expect(payoutBreakdown(1001)).toEqual({ grossCents: 1001, commissionCents: 80, vatCents: 16, adjustmentCents: 0, netCents: 905 });
    for (const g of [0, 1, 7, 999, 1250, 33_333]) {
      const b = payoutBreakdown(g);
      expect(b.commissionCents + b.vatCents + b.netCents).toBe(g);
      expect(Number.isInteger(b.netCents)).toBe(true);
    }
  });

  it('AD-12 ruling: a balance adjustment is a correction, not revenue: paid as is, no commission nor VAT on it', () => {
    expect(payoutBreakdown(0, 640)).toEqual({ grossCents: 0, commissionCents: 0, vatCents: 0, adjustmentCents: 640, netCents: 640 });
    expect(payoutBreakdown(124_000, -300)).toEqual({ grossCents: 124_000, commissionCents: 9920, vatCents: 1984, adjustmentCents: -300, netCents: 111_796 });
  });
});

describe('MR-6 IBAN', () => {
  it('format and mod-97 checksum; spaces and case are forgiven', () => {
    expect(isValidIban('FR76 3000 6000 0112 3456 7890 189')).toBe(true);
    expect(isValidIban('fr7630006000011234567890189')).toBe(true);
    expect(isValidIban('DE89 3704 0044 0532 0130 00')).toBe(true);
    expect(isValidIban('FR76 3000 6000 0112 3456 7890 188')).toBe(false); // checksum
    expect(isValidIban('FR76')).toBe(false);
    expect(isValidIban('12 3456')).toBe(false);
    expect(isValidIban('')).toBe(false);
  });

  it('normalised for the provider; only the last 4 digits are ever shown', () => {
    expect(normalizeIban(' fr76 3000 6000 0112 3456 7890 189 ')).toBe('FR7630006000011234567890189');
    expect(maskIban('0189')).toBe('····0189');
  });
});

describe('MR-6 period labels and schedule (UTC)', () => {
  it('one month, a range in one year, a range across years', () => {
    expect(payoutPeriodLabel('2026-06-03T10:00:00Z', '2026-06-28T10:00:00Z')).toBe('Juin 2026');
    expect(payoutPeriodLabel('2026-05-03T10:00:00Z', '2026-06-28T10:00:00Z')).toBe('Mai à juin 2026');
    expect(payoutPeriodLabel('2025-12-03T10:00:00Z', '2026-01-02T10:00:00Z')).toBe('Décembre 2025 à janvier 2026');
  });

  it('the automatic payout runs on the 1st of the next month', () => {
    expect(nextPayoutDate(new Date('2026-06-15T12:00:00Z'))).toBe('2026-07-01T00:00:00.000Z');
    expect(nextPayoutDate(new Date('2026-12-31T23:00:00Z'))).toBe('2027-01-01T00:00:00.000Z');
  });
});

describe('F-14 × CS-10: an erased member\'s share goes to the remaining live members, pro rata', () => {
  it('largest remainder: whole percentages that still total what was there', () => {
    // A 50, B 20, erased 30: A 50 + 30 x 5/7 = 71.43, B 20 + 30 x 2/7 = 28.57.
    expect(redistributeShare(30, [{ accountId: 'a', pct: 50 }, { accountId: 'b', pct: 20 }])).toEqual([
      { accountId: 'a', pct: 71 },
      { accountId: 'b', pct: 29 },
    ]);
  });

  it('nothing to give: unchanged', () => {
    expect(redistributeShare(0, [{ accountId: 'a', pct: 60 }, { accountId: 'b', pct: 40 }])).toEqual([
      { accountId: 'a', pct: 60 },
      { accountId: 'b', pct: 40 },
    ]);
  });

  it('fix round 1: integer remainders, never floats: whole percentages, the total kept, ties to the first in order', () => {
    // 7 freed over 33 / 33 / 34: cuts 2, 2, 2 with remainders 31, 31, 38: the last point goes to the 34.
    expect(redistributeShare(7, [{ accountId: 'a', pct: 33 }, { accountId: 'b', pct: 33 }, { accountId: 'c', pct: 34 }])).toEqual([
      { accountId: 'a', pct: 35 },
      { accountId: 'b', pct: 35 },
      { accountId: 'c', pct: 37 },
    ]);
    // 1 freed over 10 / 10 / 10: equal remainders, the first in order takes it.
    expect(redistributeShare(1, [{ accountId: 'a', pct: 10 }, { accountId: 'b', pct: 10 }, { accountId: 'c', pct: 10 }]).map((x) => x.pct)).toEqual([11, 10, 10]);
    for (let freed = 0; freed <= 100; freed += 7) {
      const out = redistributeShare(freed, [{ accountId: 'a', pct: 13 }, { accountId: 'b', pct: 29 }, { accountId: 'c', pct: 1 }]);
      expect(out.every((x) => Number.isInteger(x.pct))).toBe(true);
      expect(out.reduce((sum, x) => sum + x.pct, 0)).toBe(43 + freed);
    }
  });

  it('the erased member held everything: an equal split (no weights to follow), ties to the first in order', () => {
    expect(redistributeShare(100, [{ accountId: 'a', pct: 0 }, { accountId: 'b', pct: 0 }, { accountId: 'c', pct: 0 }])).toEqual([
      { accountId: 'a', pct: 34 },
      { accountId: 'b', pct: 33 },
      { accountId: 'c', pct: 33 },
    ]);
  });
});
