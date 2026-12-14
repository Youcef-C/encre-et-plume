'use client';

// AD-13: « Voir plus » over a cursor-paginated list. One request at a time (a double click never appends twice),
// a failed page is reported instead of swallowed, and reset() drops what was appended (after a change, the
// caller refetches the first page; a load still in flight from before is discarded).
import { useRef, useState } from 'react';

type CursorPage<T> = { items: T[]; nextCursor: string | null };

export function useLoadMore<T>(first: CursorPage<T> | null | undefined, load: (cursor: string) => Promise<CursorPage<T>>) {
  const [more, setMore] = useState<CursorPage<T> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const inFlight = useRef(false);
  const gen = useRef(0);
  const next = more ? more.nextCursor : (first?.nextCursor ?? null);

  const loadMore = async () => {
    if (!next || inFlight.current) return;
    const g = gen.current;
    inFlight.current = true;
    setBusy(true);
    setError(false);
    try {
      const r = await load(next);
      if (g === gen.current) setMore((m) => ({ items: [...(m?.items ?? []), ...r.items], nextCursor: r.nextCursor }));
    } catch {
      if (g === gen.current) setError(true);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const reset = () => {
    gen.current++;
    setMore(null);
    setError(false);
  };
  return { items: [...(first?.items ?? []), ...(more?.items ?? [])], next, busy, error, loadMore, reset };
}
