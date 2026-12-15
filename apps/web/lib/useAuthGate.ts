'use client';

// One gate for every « sign in first » action. While /auth/me is still in flight a missing account does
// NOT mean a visitor: the click is held and decided once the session resolves (act when signed in,
// redirect with ?redirect=<current path> when a visitor). A known account acts at once.
import { useCallback, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import type { AccountSummary } from '@encre-et-plume/shared';
import { safeRedirect } from '../components/LoginForm';
import { useSession } from './session';

export function useAuthGate(account: AccountSummary | null) {
  const router = useRouter();
  const { loading } = useSession();
  const held = useRef<(() => void) | null>(null);

  const decide = useCallback(
    (act: () => void) => {
      if (account) return act();
      const here = safeRedirect(window.location.pathname + window.location.search);
      router.push(`/connexion?redirect=${encodeURIComponent(here)}`);
    },
    [account, router],
  );

  useEffect(() => {
    if ((loading && !account) || !held.current) return;
    const act = held.current;
    held.current = null;
    decide(act);
  }, [loading, account, decide]);

  // ponytail: the latest held click wins; a second click while loading replaces the first.
  return useCallback(
    (act: () => void) => {
      if (loading && !account) held.current = act;
      else decide(act);
    },
    [loading, account, decide],
  );
}
