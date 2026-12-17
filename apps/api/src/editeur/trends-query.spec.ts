import { BadRequestException } from '@nestjs/common';
import { trendPeriod } from '@encre-et-plume/shared';
import { asAdmin, parseTrendsQuery, trendsKey } from './trends-query';

const now = new Date('2026-12-17T10:00:00Z'); // yesterday = 2026-12-16

describe('Task 36 trendPeriod (shared): presets, from/to and the previous window', () => {
  it('presets end yesterday; the comparison is the equal-length period just before', () => {
    expect(trendPeriod({}, now)).toEqual({ from: '2026-11-17', to: '2026-12-16', days: 30, prevFrom: '2026-10-18', prevTo: '2026-11-16' });
    expect(trendPeriod({ window: '7' }, now)).toEqual({ from: '2026-12-10', to: '2026-12-16', days: 7, prevFrom: '2026-12-03', prevTo: '2026-12-09' });
    expect(trendPeriod({ window: '90' }, now)).toMatchObject({ from: '2026-09-18', days: 90, prevTo: '2026-09-17' });
    expect(trendPeriod({ window: '365' }, now)).toMatchObject({ from: '2025-12-17', to: '2026-12-16', days: 365, prevFrom: '2024-12-17' });
  });

  it('a custom period: both ends included, the previous one as long, across a month and a leap day', () => {
    expect(trendPeriod({ from: '2026-12-01', to: '2026-12-10' }, now)).toEqual({ from: '2026-12-01', to: '2026-12-10', days: 10, prevFrom: '2026-11-21', prevTo: '2026-11-30' });
    expect(trendPeriod({ from: '2024-03-01', to: '2024-03-01' }, now)).toEqual({ from: '2024-03-01', to: '2024-03-01', days: 1, prevFrom: '2024-02-29', prevTo: '2024-02-29' });
    expect(trendPeriod({ from: '2025-12-16', to: '2026-12-16' }, now)).toMatchObject({ days: 366 }); // the most allowed
    expect(trendPeriod({ window: '7', from: '2026-12-01', to: '2026-12-02' }, now)).toMatchObject({ days: 2 }); // dates win
  });

  it('refuses in French: half a range, bad dates, reversed, today or later, too long, unknown window', () => {
    expect(trendPeriod({ from: '2026-12-01' }, now)).toBe('Indiquez le début et la fin de la période.');
    expect(trendPeriod({ from: '2026-02-30', to: '2026-03-01' }, now)).toBe('Date invalide : utilisez le format AAAA-MM-JJ.');
    expect(trendPeriod({ from: '01/12/2026', to: '2026-12-02' }, now)).toBe('Date invalide : utilisez le format AAAA-MM-JJ.');
    expect(trendPeriod({ from: '2026-12-10', to: '2026-12-01' }, now)).toBe('Le début de la période doit précéder sa fin.');
    expect(trendPeriod({ from: '2026-12-10', to: '2026-12-17' }, now)).toBe('La période doit se terminer au plus tard hier.');
    expect(trendPeriod({ from: '2025-12-15', to: '2026-12-16' }, now)).toBe('La période ne peut pas dépasser 366 jours.');
    for (const window of ['14', '7.0', ' 7', 'abc', '']) expect(trendPeriod({ window }, now)).toBe('Période inconnue.');
  });
});

describe('Task 36 parseTrendsQuery', () => {
  const bad = (raw: Record<string, unknown>) => {
    try {
      parseTrendsQuery(raw, now);
    } catch (e) {
      expect(e).toBeInstanceOf(BadRequestException);
      return (e as BadRequestException).message;
    }
    throw new Error('accepted');
  };

  it('defaults: 30 days, no filter, 10 rows', () => {
    expect(parseTrendsQuery({}, now)).toEqual({
      scope: 'publisher',
      period: trendPeriod({}, now),
      genreIds: [],
      genres: [],
      format: null,
      limit: 10,
    });
  });

  it('keeps window=7|30 working and takes from/to', () => {
    expect(parseTrendsQuery({ window: '7' }, now).period.days).toBe(7);
    expect(parseTrendsQuery({ from: '2026-12-01', to: '2026-12-10' }, now).period).toMatchObject({ from: '2026-12-01', to: '2026-12-10' });
  });

  it('genre: vocabulary ids, read as the fr labels Work.genre stores; format; limit capped at 50', () => {
    const q = parseTrendsQuery({ genre: 'seinen,shonen', format: 'histoire', limit: '200' }, now);
    expect(q).toMatchObject({ genreIds: ['seinen', 'shonen'], genres: ['Seinen', 'Shōnen'], format: 'histoire', limit: 50 });
    expect(parseTrendsQuery({ limit: '20', format: '' }, now)).toMatchObject({ limit: 20, format: null });
    expect(parseTrendsQuery({ genre: 'seinen,josei,seinen' }, now).genreIds).toEqual(['seinen', 'josei']); // no repeats in the IN list
  });

  it('trendsKey: one cache key per normalised query (genre order and repeats do not matter)', () => {
    const k = (raw: Record<string, unknown>) => trendsKey(parseTrendsQuery(raw, now));
    expect(k({ genre: 'seinen,josei' })).toBe(k({ genre: 'josei,seinen,josei', window: '30' }));
    expect(k({})).toBe('publisher:2026-11-17:2026-12-16::all:10');
    expect(new Set([k({}), k({ format: 'manga' }), k({ limit: '20' }), k({ window: '7' }), k({ genre: 'josei' })]).size).toBe(5);
  });

  it('400 in French for a bad period, an unknown genre, format, row count or parameter', () => {
    expect(bad({ from: '2026-12-10', to: '2026-12-17' })).toBe('La période doit se terminer au plus tard hier.');
    expect(bad({ window: '14' })).toBe('Période inconnue.');
    expect(bad({ genre: 'seinen,nope' })).toBe('Genre inconnu : nope.');
    expect(bad({ format: 'roman' })).toBe('Format inconnu.');
    for (const limit of ['0', '-3', '2.5', 'dix']) expect(bad({ limit })).toBe('Nombre de lignes invalide.');
    expect(bad({ sort: 'reads' })).toBe('Paramètre inconnu : sort.');
    expect(bad({ genre: ['seinen', 'josei'] })).toBe('Paramètre invalide : genre.'); // repeated keys arrive as an array
    expect(bad({ scope: 'admin' })).toBe('Paramètre inconnu : scope.'); // Task 36 fix 2: the scope is the server's call
  });

  it('Task 36 fix 2: the publisher scope by default; asAdmin is the admin endpoints\' own call, and the cache keys differ', () => {
    const q = parseTrendsQuery({ window: '7' }, now);
    expect(q.scope).toBe('publisher');
    expect(asAdmin(q)).toEqual({ ...q, scope: 'admin' });
    expect(trendsKey(asAdmin(q))).toBe(trendsKey(q).replace(/^publisher:/, 'admin:'));
    expect(trendsKey(asAdmin(q))).not.toBe(trendsKey(q));
  });

  it('accepts the extra keys a caller owns (the export list)', () => {
    expect(parseTrendsQuery({ list: 'daily' }, now, ['list']).limit).toBe(10);
  });
});
