'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { AccountSummary } from '@encre-et-plume/shared';
import { getMe, logout as apiLogout, SESSION_CHECK_EVENT } from './api';

interface SessionCtx {
  account: AccountSummary | null;
  loading: boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

export const SessionContext = createContext<SessionCtx>({
  account: null,
  loading: true,
  refresh: async () => {},
  logout: async () => {},
});

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [account, setAccount] = useState<AccountSummary | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setAccount(await getMe());
    } catch {
      setAccount(null);
    } finally {
      setLoading(false);
    }
  }, []);

  const logout = useCallback(async () => {
    await apiLogout().catch(() => {});
    setAccount(null);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // CS-5 Fb-8 (author-identity drift) — the session cookie is authoritative for who signs API requests,
  // but a shared browser cookie jar (a second account logged in another tab) silently overwrites it while
  // this tab still displays the first account. Re-fetch /auth/me on focus / tab-visible and, when the
  // account id actually changed, swap context so the displayed identity matches the cookie that signs
  // writes (comments/corrections are then attributed to the acting account, never a stale one).
  // Task 25: when the « Voir en tant que » mode started or ended meanwhile (its expiry, « Quitter » in another tab,
  // a mode started elsewhere), reload: no screen may mix the viewed account's data with the admin's own session.
  const accountRef = useRef<AccountSummary | null>(null);
  accountRef.current = account;
  const revalidate = useCallback(async () => {
    try {
      const next = await getMe();
      const prev = accountRef.current;
      if (prev && !!prev.viewAs !== !!next.viewAs) return window.location.reload();
      setAccount((p) => (p?.id === next?.id ? p : next));
    } catch {
      setAccount((p) => (p === null ? p : null));
    }
  }, []);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void revalidate();
    };
    const check = () => void revalidate();
    window.addEventListener('focus', check);
    window.addEventListener(SESSION_CHECK_EVENT, check); // Task 25: a refused write the page did not expect
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', check);
      window.removeEventListener(SESSION_CHECK_EVENT, check);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [revalidate]);

  // Task 25: the mode ends on its own at `until`: look again then (and reload into the admin's session).
  const until = account?.viewAs?.until;
  useEffect(() => {
    if (!until) return;
    const t = setTimeout(() => void revalidate(), Math.max(0, Date.parse(until) - Date.now()) + 1000);
    return () => clearTimeout(t);
  }, [until, revalidate]);

  return (
    <SessionContext.Provider value={{ account, loading, refresh, logout }}>
      {children}
    </SessionContext.Provider>
  );
}

export const useSession = () => useContext(SessionContext);
