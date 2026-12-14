'use client';

// AD-10: « Mon activité », the signed-in person's own action log (transparency: sessions, edits, decisions).
import Link from 'next/link';
import { getMyActionLog } from '../../lib/api';
import { useSession } from '../../lib/session';
import ActionLogTable from './ActionLogTable';

export default function MonActiviteClient() {
  const { account, loading } = useSession();
  if (loading) return <div aria-busy="true" style={{ minHeight: 300 }} />;
  if (!account) {
    return (
      <div style={{ maxWidth: 640, margin: '60px auto', padding: '0 20px', textAlign: 'center' }}>
        <p style={{ color: 'var(--muted)', marginBottom: 16 }}>Connectez-vous pour voir l&apos;activité de votre compte.</p>
        <Link href="/connexion?redirect=%2Fmon-activite" className="ep-btn-primary" style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, padding: '10px 20px', textDecoration: 'none' }}>
          Se connecter
        </Link>
      </div>
    );
  }
  return (
    <div style={{ maxWidth: 1000, margin: '0 auto', padding: '32px 20px' }}>
      <div className="ep-eyebrow" style={{ marginBottom: 6 }}>
        Compte › Paramètres
      </div>
      <h1 className="ep-page-title" style={{ fontSize: 32, marginBottom: 8 }}>
        Mon activité
      </h1>
      <p style={{ color: 'var(--muted)', margin: '0 0 18px' }}>Les connexions, modifications et décisions enregistrées sur votre compte, de la plus récente à la plus ancienne.</p>
      <ActionLogTable load={getMyActionLog} caption={() => 'Mon activité'} />
    </div>
  );
}
