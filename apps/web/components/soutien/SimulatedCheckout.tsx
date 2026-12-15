'use client';

// MR-1 « paiement simulé » — the stand-in for the provider's hosted payment page, served only while
// no payment key is configured (dev, CI, e2e): the API's fake provider sends the checkout here.
// Clearly marked as a simulation and asks for no card. « Simuler le paiement » makes the API emit the
// signed provider event into the real webhook path, then returns to the support page like the
// provider would. Return addresses are same-site paths only (never an open redirect).
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { formatEuros } from '../../lib/work';
import { WarningIcon } from '../icons';

const samePath = (p: string | undefined) => (p && p.startsWith('/') && !p.startsWith('//') && !p.startsWith('/\\') ? p : '/');

export default function SimulatedCheckout({
  session,
  montant,
  libelle,
  ok,
  annule,
  frequence,
}: {
  session?: string;
  montant?: string;
  libelle?: string;
  ok?: string;
  annule?: string;
  /** MR-3: `unique` for a one-off donation (else a monthly subscription). */
  frequence?: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cents = Number(montant);

  async function pay() {
    if (!session) return;
    setPending(true);
    setError(null);
    try {
      await api.paySimulated(session);
      router.push(samePath(ok));
    } catch (e) {
      setError(apiErrorMessage(e));
      setPending(false);
    }
  }

  return (
    <main style={{ maxWidth: 460, margin: '0 auto', padding: '40px 20px 60px' }}>
      <div style={{ background: 'var(--surface)', border: '1px solid var(--ink)', borderRadius: 4, overflow: 'hidden' }}>
        <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--line)', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 10, letterSpacing: '.16em', textTransform: 'uppercase', color: 'var(--red-text)', fontWeight: 700 }}>
            Environnement de démonstration
          </span>
          <h1 className="ep-page-title" style={{ fontSize: 28 }}>
            Paiement simulé
          </h1>
        </div>
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <p
            style={{
              margin: 0,
              display: 'flex',
              gap: 9,
              alignItems: 'flex-start',
              fontSize: 13,
              lineHeight: 1.5,
              border: '1px solid var(--red)',
              background: 'var(--red-soft)',
              borderRadius: 4,
              padding: 11,
            }}
          >
            <WarningIcon size={15} style={{ color: 'var(--red-text)', flex: 'none', marginTop: 2 }} />
            <span>
              Aucun prestataire de paiement n&apos;est configuré : aucun paiement réel n&apos;est effectué et aucune carte n&apos;est demandée.
            </span>
          </p>
          {libelle && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <b style={{ fontSize: 14 }}>{libelle}</b>
              {Number.isFinite(cents) && cents > 0 && <span style={{ fontSize: 13, color: 'var(--muted)' }}>{formatEuros(cents)} €{frequence === 'unique' ? ', paiement unique' : ' par mois'}</span>}
            </div>
          )}
          {error && (
            <p role="alert" style={{ margin: 0, fontSize: 12, fontWeight: 700, color: 'var(--red-text)' }}>
              {error}
            </p>
          )}
        </div>
        <div style={{ padding: '11px 16px', borderTop: '1px solid var(--line)', background: 'var(--surface2)', display: 'flex', gap: 7, flexWrap: 'wrap' }}>
          <button type="button" onClick={() => router.push(samePath(annule))} className="ep-btn-secondary" style={{ flex: '1 1 0', minHeight: 44 }}>
            Annuler
          </button>
          <button type="button" onClick={() => void pay()} disabled={pending || !session} className="ep-btn-primary" style={{ flex: '1 1 0', minHeight: 44 }}>
            Simuler le paiement
          </button>
        </div>
      </div>
    </main>
  );
}
