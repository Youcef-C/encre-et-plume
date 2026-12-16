'use client';

// AD-1: the admin table's state lives in the URL (shareable, back-button friendly). Every non-reserved
// query key is a filter (comma-separated values); the search box is debounced 300 ms before it hits the URL.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ADMIN_LIST_SIZES, type AdminListSize, type SortDir } from '@encre-et-plume/shared';
import type { AdminListParams } from '../../../lib/api';

const RESERVED = ['q', 'sort', 'dir', 'page', 'size', 'ids'];

/** `ignoreKeys`: other query keys the page owns (never sent as filters). */
export function useAdminListState(ignoreKeys: readonly string[] = []) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const spString = sp.toString();

  const [q, setQ] = useState(sp.get('q') ?? '');
  const [debouncedQ, setDebouncedQ] = useState(q);

  const params = useMemo<AdminListParams>(() => {
    const size = Number(sp.get('size'));
    const dir = sp.get('dir');
    const filters: Record<string, string[]> = {};
    sp.forEach((v, k) => {
      if (!RESERVED.includes(k) && !ignoreKeys.includes(k) && v) filters[k] = v.split(',').filter(Boolean);
    });
    return {
      q: debouncedQ || undefined,
      sort: sp.get('sort') ?? undefined,
      dir: dir === 'asc' || dir === 'desc' ? (dir as SortDir) : undefined,
      page: Math.max(1, Number(sp.get('page')) || 1),
      size: ((ADMIN_LIST_SIZES as readonly number[]).includes(size) ? size : ADMIN_LIST_SIZES[0]) as AdminListSize,
      filters,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spString, debouncedQ]);

  const spRef = useRef(sp);
  spRef.current = sp;
  const write = useCallback(
    (mutate: (next: URLSearchParams) => void) => {
      const next = new URLSearchParams(spRef.current.toString());
      mutate(next);
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [router, pathname],
  );

  const setParam = (key: string, value: string | null, resetPage = true) =>
    write((n) => {
      if (value) n.set(key, value);
      else n.delete(key);
      if (resetPage) n.delete('page');
    });

  // Debounce the search into both the fetch params and the URL.
  const first = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (q === debouncedQ) return; // already applied (Enter, clear)
    timer.current = setTimeout(() => {
      setDebouncedQ(q);
      setParam('q', q || null);
    }, 300);
    return () => clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  /** Apply a search now (Enter, clear, Escape): cancels the pending debounce. */
  const commitQ = (value: string) => {
    clearTimeout(timer.current);
    setQ(value);
    setDebouncedQ(value);
    setParam('q', value || null);
  };

  // The URL stays the source of truth: back/forward and reload put its `q` back in the box.
  const urlQ = sp.get('q') ?? '';
  useEffect(() => {
    if (urlQ === debouncedQ) return;
    clearTimeout(timer.current);
    setQ(urlQ);
    setDebouncedQ(urlQ);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlQ]);

  const toggleSort = (key: string) =>
    write((n) => {
      const desc = n.get('sort') === key && n.get('dir') === 'asc';
      n.set('sort', key);
      n.set('dir', desc ? 'desc' : 'asc');
      n.delete('page');
    });

  const setSort = (key: string | null, dir = 'asc') =>
    write((n) => {
      if (key) {
        n.set('sort', key);
        n.set('dir', dir);
      } else {
        n.delete('sort');
        n.delete('dir');
      }
      n.delete('page');
    });

  const reset = () => {
    setQ('');
    setDebouncedQ('');
    write((n) => [...n.keys()].forEach((k) => n.delete(k)));
  };

  /** Clear these filter keys in ONE write (two setFilter calls would overwrite each other). */
  const clearFilters = (keys?: string[]) =>
    write((n) => {
      const all = [...n.keys()].filter((k) => !RESERVED.includes(k) && !ignoreKeys.includes(k));
      (keys ?? all).forEach((k) => n.delete(k));
      n.delete('page');
    });

  return {
    commitQ,
    clearFilters,
    params,
    q,
    setQ,
    spString,
    setFilter: (key: string, values: string[]) => setParam(key, values.join(',') || null),
    setPage: (page: number) => setParam('page', page > 1 ? String(page) : null, false),
    setSize: (size: number) =>
      write((n) => {
        n.set('size', String(size));
        n.delete('page');
      }),
    toggleSort,
    setSort,
    reset,
  };
}
