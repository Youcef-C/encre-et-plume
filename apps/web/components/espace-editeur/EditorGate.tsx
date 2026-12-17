'use client';

// PE-1: StaffGate for the editor space, except that an editor whose maison is not verified yet gets the
// verification guard (message + request) rather than a 404. Task 26: a member gets that guard too (they ask for
// the space from it), and a visitor goes to the login page and comes back here. Staff are gated exactly as before.
import { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import StaffGate from '../StaffGate';
import { useSession } from '../../lib/session';
import { useEffectiveRole } from '../../lib/role';
import EditorVerificationGuard from './EditorVerificationGuard';

export default function EditorGate({ children }: { children: React.ReactNode }) {
  const { account, loading } = useSession();
  const { effectiveRole } = useEffectiveRole();
  const router = useRouter();
  const pathname = usePathname();
  const visitor = !loading && !account;
  useEffect(() => {
    if (visitor) router.replace(`/connexion?redirect=${encodeURIComponent(pathname)}`);
  }, [visitor, router, pathname]);

  if (visitor) return <div aria-busy="true" style={{ minHeight: 300 }} />;
  // A simulated role (demo builds) keeps today's gate: only the account's own role asks.
  const asking = account && effectiveRole === account.role && (account.role === 'utilisateur' || (account.role === 'editor' && account.verified !== true));
  if (asking) return <EditorVerificationGuard member={account.role === 'utilisateur'} />;
  return <StaffGate role="editor">{children}</StaffGate>;
}
