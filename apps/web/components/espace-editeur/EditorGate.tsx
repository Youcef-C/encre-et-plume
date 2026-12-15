'use client';

// PE-1: StaffGate for the editor space, except that an editor whose maison is not verified yet gets the
// verification guard (message + request) rather than a 404. Everyone else is gated exactly as before.
import StaffGate from '../StaffGate';
import { useSession } from '../../lib/session';
import { useEffectiveRole } from '../../lib/role';
import EditorVerificationGuard from './EditorVerificationGuard';

export default function EditorGate({ children }: { children: React.ReactNode }) {
  const { account } = useSession();
  const { effectiveRole } = useEffectiveRole();
  if (account?.role === 'editor' && effectiveRole === 'editor' && account.verified !== true) return <EditorVerificationGuard />;
  return <StaffGate role="editor">{children}</StaffGate>;
}
