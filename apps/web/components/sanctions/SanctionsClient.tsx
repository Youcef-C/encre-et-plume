'use client';

// AD-13: « Mes sanctions », the notice of a signed-in person (a suspended account can sign in and read). Warnings
// are acknowledged here; each sanction can be appealed once.
import Link from 'next/link';
import { acknowledgeSanction, appealMySanction, getMySanctions } from '../../lib/api';
import { useSession } from '../../lib/session';
import { useFetchState } from '../../lib/useFetchState';
import SanctionCard from './SanctionCard';
import { useState } from 'react';
import type { SanctionDto } from '@encre-et-plume/shared';

export default function SanctionsClient() {
  const { account, loading, refresh } = useSession();
  const { state, data, retry } = useFetchState(() => (account ? getMySanctions() : Promise.resolve({ items: [], nextCursor: null })), [account?.id]);
  const [more, setMore] = useState<{ items: SanctionDto[]; nextCursor: string | null } | null>(null);
  const items = [...(data?.items ?? []), ...(more?.items ?? [])];
  const next = more ? more.nextCursor : (data?.nextCursor ?? null);

  if (loading) return <div aria-busy="true" style={{ minHeight: 300 }} />;
  if (!account) {
    return (
      <div style={{ maxWidth: 640, margin: '60px auto', padding: '0 20px', textAlign: 'center' }}>
        <p style={{ color: 'var(--muted)', marginBottom: 16 }}>Connectez-vous pour voir les sanctions de votre compte.</p>
        <Link href="/connexion?redirect=%2Fsanctions" className="ep-btn-primary" style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, padding: '10px 20px', textDecoration: 'none' }}>
          Se connecter
        </Link>
      </div>
    );
  }
  return (
    <div style={{ maxWidth: 720, margin: '0 auto', padding: '32px 20px' }}>
      <h1 className="ep-page-title" style={{ fontSize: 32, marginBottom: 16 }}>
        Sanctions de mon compte
      </h1>
      {state === 'error' ? (
        <div className="ep-card" style={{ padding: 17 }}>
          <p style={{ color: 'var(--red-text)', fontWeight: 700, margin: '0 0 10px' }}>Impossible de charger vos sanctions.</p>
          <button type="button" className="ep-btn-secondary" onClick={retry} style={{ minHeight: 44, padding: '0 16px' }}>
            Réessayer
          </button>
        </div>
      ) : state === 'loading' || !data ? (
        <div role="status" aria-busy="true" aria-label="Chargement de vos sanctions" className="ep-skeleton-delayed ep-card" style={{ height: 120 }} />
      ) : items.length === 0 ? (
        <div className="ep-card" style={{ padding: 17 }}>
          <p style={{ margin: 0, color: 'var(--muted)' }}>Aucune sanction sur votre compte.</p>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 14 }}>
          {items.map((s) => (
            <SanctionCard
              key={s.id}
              s={s}
              onAppeal={(m) => appealMySanction(s.id, m)}
              onAcknowledge={() => acknowledgeSanction(s.id)}
              onChanged={() => {
                setMore(null);
                retry();
                void refresh(); // the banner reads /auth/me
              }}
            />
          ))}
          {next && (
            <button type="button" className="ep-btn-secondary" onClick={() => void getMySanctions(next).then((r) => setMore({ items: [...(more?.items ?? []), ...r.items], nextCursor: r.nextCursor }))} style={{ minHeight: 44, padding: '0 16px', justifySelf: 'start' }}>
              Voir plus
            </button>
          )}
        </div>
      )}
    </div>
  );
}
