import { describe, it, expect } from 'vitest';
import { formatLikeCount, countdownLabel, publishedLabel } from '../lib/home';

describe('formatLikeCount', () => {
  it('formats 8100 as "8,1k"', () => {
    expect(formatLikeCount(8100)).toBe('8,1k');
  });
  it('formats 5700 as "5,7k"', () => {
    expect(formatLikeCount(5700)).toBe('5,7k');
  });
  it('formats 570 as "570" (no k suffix under 1000)', () => {
    expect(formatLikeCount(570)).toBe('570');
  });
  it('drops the trailing ",0" for round thousands', () => {
    expect(formatLikeCount(4000)).toBe('4k');
  });
});

describe('countdownLabel', () => {
  it('formats "dans 1 j" for a release 20 hours away (ceil to 1 day)', () => {
    const now = new Date('2026-06-18T22:00:00.000Z');
    expect(countdownLabel('2026-06-19T18:00:00.000Z', now)).toBe('dans 1 j');
  });
  it('formats "dans 4 j"', () => {
    const now = new Date('2026-06-15T18:00:00.000Z');
    expect(countdownLabel('2026-06-19T18:00:00.000Z', now)).toBe('dans 4 j');
  });
});

describe('publishedLabel', () => {
  // Local-time dates (no Z): the label counts the viewer's calendar days.
  const now = new Date(2026, 11, 13, 15, 0);
  it('says « publié ce matin » for a morning release today', () => {
    expect(publishedLabel(new Date(2026, 11, 13, 7, 30).toISOString(), now)).toBe('publié ce matin');
  });
  it("says « publié aujourd'hui » for an afternoon release today", () => {
    expect(publishedLabel(new Date(2026, 11, 13, 14, 0).toISOString(), now)).toBe("publié aujourd'hui");
  });
  it('says « publié hier » across midnight', () => {
    expect(publishedLabel(new Date(2026, 11, 12, 23, 50).toISOString(), now)).toBe('publié hier');
  });
  it('counts days within the week', () => {
    expect(publishedLabel(new Date(2026, 11, 9, 10, 0).toISOString(), now)).toBe('publié il y a 4 jours');
  });
  it('falls back to the date after a week', () => {
    expect(publishedLabel(new Date(2026, 8, 9, 10, 0).toISOString(), now)).toBe('publié le 9 septembre');
  });
});
