import { describe, it, expect } from 'vitest';
import { addDays, dayKey, periodRange, shiftAnchor, weekStart } from '../lib/calendrier';

describe('calendrier date maths', () => {
  it('weeks run Monday to Monday', () => {
    const wed = new Date(2026, 11, 16);
    expect(dayKey(weekStart(wed))).toBe('2026-12-14');
    const r = periodRange('semaine', wed);
    expect(dayKey(r.start)).toBe('2026-12-14');
    expect(dayKey(r.end)).toBe('2026-12-21');
    expect(r.days).toBe(7);
  });

  it('the month grid is whole weeks, 4 to 6 of them (within the API 6-week cap)', () => {
    const dec = periodRange('mois', new Date(2026, 11, 15)); // 1 Dec 2026 is a Tuesday: 5 weeks
    expect(dayKey(dec.start)).toBe('2026-11-30');
    expect(dec.days).toBe(35);
    expect(periodRange('mois', new Date(2027, 1, 10)).days).toBe(28); // Feb 2027 starts on a Monday
    for (let m = 0; m < 24; m++) expect(periodRange('mois', new Date(2026, m, 1)).days).toBeLessThanOrEqual(42);
  });

  it('prev/next moves a week or a month', () => {
    expect(dayKey(shiftAnchor('semaine', new Date(2026, 11, 14), 1))).toBe('2026-12-21');
    expect(dayKey(shiftAnchor('mois', new Date(2026, 11, 20), -1))).toBe('2026-11-01');
    expect(dayKey(addDays(new Date(2026, 11, 31), 1))).toBe('2027-01-01');
  });
});
