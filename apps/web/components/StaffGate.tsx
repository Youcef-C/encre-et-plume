'use client';

// F-2 — gates a staff space (editor / rédaction / admin) on the session's role. The web app can't read
// the API's host-only session cookie on its server, so this runs on /auth/me's account. It keeps the
// screens away from the wrong people; the API's RolesGuard is what protects the data behind them.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { UserRole } from '@encre-et-plume/shared';
import { useSession } from '../lib/session';
import { canReach, useEffectiveRole } from '../lib/role';
import NotFound from '../app/not-found';

export default function StaffGate({ role, children }: { role: UserRole | readonly UserRole[]; children: React.ReactNode }) {
  const { account, loading } = useSession();
  const { effectiveRole } = useEffectiveRole();
  const pathname = usePathname();

  if (loading) return <div aria-busy="true" style={{ minHeight: 300 }} />;

  if (!account) {
    return (
      <div style={{ maxWidth: 640, margin: '60px auto', padding: '0 20px', textAlign: 'center' }}>
        <h1 className="ep-page-title" style={{ fontSize: 32, marginBottom: 10 }}>
          Espace réservé
        </h1>
        <p style={{ color: 'var(--muted)', fontSize: 15, marginBottom: 20 }}>Connectez-vous avec un compte autorisé pour y accéder.</p>
        <Link
          href={`/connexion?redirect=${encodeURIComponent(pathname)}`}
          className="ep-btn-primary"
          style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, padding: '10px 20px', textDecoration: 'none' }}
        >
          Se connecter
        </Link>
      </div>
    );
  }

  // ponytail: a 404, not a 403 — don't confirm to the wrong account that a staff space lives here.
  if (!canReach(role, effectiveRole, account)) return <NotFound />;

  return <>{children}</>;
}
