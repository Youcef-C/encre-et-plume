'use client';

// Task 36: the statistics pages' period and filters live in the URL (shareable; each change is a history entry, so back
// and forward step through them). Keys: `days` (a preset, 30 when absent) or `from`/`to` (« Personnalisée »), `genre`
// (vocabulary ids, comma separated), `format`. The ranked lists' depth is page state, not URL.
import { useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { TREND_DEFAULT_WINDOW, TRENDS_LIMIT, TRENDS_LIMIT_MAX, trendPeriod, type TrendPeriod, type TrendsResponse } from '@encre-et-plume/shared';
import { getTrends, type TrendsParams } from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';

export type TrendsQueryState = ReturnType<typeof useTrendsQuery>;

export function useTrendsQuery() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const from = sp.get('from') ?? '';
  const to = sp.get('to') ?? '';
  const custom = Boolean(from || to);
  const days = custom ? null : Number(sp.get('days') ?? TREND_DEFAULT_WINDOW);
  const genre = (sp.get('genre') ?? '').split(',').filter(Boolean);
  const format = sp.get('format') ?? '';
  // Resolved here as well as on the server: a hand-edited URL shows the reason instead of a request that 400s.
  const period: TrendPeriod | string = trendPeriod(custom ? { from, to } : { window: sp.get('days') ?? undefined });
  const params: TrendsParams = { ...(custom ? { from, to } : { window: days! }), genre, format: format || undefined };

  const write = (mutate: (n: URLSearchParams) => void) => {
    const n = new URLSearchParams(sp.toString());
    mutate(n);
    const qs = n.toString();
    router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };
  const setOrDrop = (n: URLSearchParams, k: string, v: string) => (v ? n.set(k, v) : n.delete(k));

  return {
    days,
    custom,
    from,
    to,
    genre,
    format,
    period,
    params,
    /** « 7 j » … « 12 mois »: the default 30 leaves the URL clean. */
    setPreset: (w: number) =>
      write((n) => {
        n.delete('from');
        n.delete('to');
        setOrDrop(n, 'days', w === TREND_DEFAULT_WINDOW ? '' : String(w));
      }),
    setCustom: (f: string, t: string) =>
      write((n) => {
        n.delete('days');
        n.set('from', f);
        n.set('to', t);
      }),
    setGenre: (ids: string[]) => write((n) => setOrDrop(n, 'genre', ids.join(','))),
    setFormat: (f: string) => write((n) => setOrDrop(n, 'format', f)),
    reset: () => write((n) => ['days', 'from', 'to', 'genre', 'format'].forEach((k) => n.delete(k))),
  };
}

export type RankList = 'genres' | 'titles' | 'talents' | 'rated' | 'regions';
const START: Record<RankList, number> = { genres: TRENDS_LIMIT, titles: TRENDS_LIMIT, talents: TRENDS_LIMIT, rated: TRENDS_LIMIT, regions: TRENDS_LIMIT };

/**
 * The trends of the query, and the rows each ranked list shows. The request asks ten rows beyond the deepest list (capped at
 * 50), so « Afficher plus » shows only when more rows exist and its next ten are already on screen. The last answer stays
 * on screen while the next one loads (no blank page on a filter change), never after an error. `load` is the endpoint: the
 * publisher view (GET /editeur/trends) by default, the admin page passes its own (GET /admin/stats/trends, admin scope).
 */
export function useTrends(q: TrendsQueryState, load: (p: TrendsParams) => Promise<TrendsResponse> = getTrends) {
  const [shown, setShown] = useState(START);
  const limit = Math.min(TRENDS_LIMIT_MAX, Math.max(...Object.values(shown)) + TRENDS_LIMIT);
  const p = { ...q.params, limit };
  const feed = useFetchState<TrendsResponse>(
    () => (typeof q.period === 'string' ? Promise.reject({ statusCode: 400, message: q.period }) : load(p)),
    [JSON.stringify(p), typeof q.period === 'string' ? q.period : ''],
  );
  const last = useRef<TrendsResponse | null>(null);
  if (feed.data) last.current = feed.data;
  return {
    feed,
    data: feed.state === 'error' ? null : (feed.data ?? last.current),
    shown,
    more: (list: RankList) => setShown((s) => ({ ...s, [list]: Math.min(TRENDS_LIMIT_MAX, s[list] + TRENDS_LIMIT) })),
  };
}
