'use client';

// The admin home: one card per queue waiting for staff, linking to its section. A null count is admin-only
// and withheld by the API, so a maintainer simply gets fewer cards. Counts are figures with labels.
import Link from 'next/link';
import type { AdminOverview } from '@encre-et-plume/shared';
import { getAdminOverview } from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';

const nf = new Intl.NumberFormat('fr-FR');

const CARDS: { key: keyof AdminOverview; label: string; href: string }[] = [
  { key: 'reportsToHandle', label: 'Signalements à traiter', href: '/admin/signalements?status=a_traiter' },
  { key: 'ticketsOpen', label: 'Demandes d’assistance', href: '/admin/assistance?status=new,open' },
  { key: 'appealsPending', label: 'Appels de sanctions', href: '/admin/appels?status=pending' },
  { key: 'contestsPending', label: 'Concours à valider', href: '/admin/concours?state=pending' },
  { key: 'articlesPending', label: 'Actualités à valider', href: '/admin/articles?status=pending_review' },
  { key: 'editorsPending', label: 'Comptes éditeurs à vérifier', href: '/admin/comptes-editeurs?status=pending' },
  { key: 'failedJobs', label: 'Tâches en échec', href: '/admin/queues' },
  { key: 'refundRequests', label: 'Demandes de remboursement', href: '/admin/finances/remboursements?status=pending' },
  { key: 'disputes', label: 'Litiges ouverts', href: '/admin/finances/litiges?status=open' },
];

export default function AdminHome() {
  const { state, data, retry } = useFetchState(() => getAdminOverview(), []);

  return (
    <section aria-labelledby="admin-home-title">
      <h2 id="admin-home-title" className="ep-page-title" style={{ fontSize: 28, marginBottom: 14 }}>
        Accueil
      </h2>
      {state === 'error' ? (
        <div className="ep-card" style={{ padding: 17 }}>
          <p style={{ color: 'var(--red-text)', fontWeight: 700, margin: '0 0 10px' }}>Impossible de charger l’accueil.</p>
          <button type="button" className="ep-btn-secondary" onClick={retry} style={{ minHeight: 44, padding: '0 16px' }}>
            Réessayer
          </button>
        </div>
      ) : state === 'loading' || !data ? (
        <div role="status" aria-busy="true" aria-label="Chargement de l’accueil" className="ep-skeleton-delayed" style={grid}>
          {[1, 2, 3, 4].map((i) => (
            <div key={i} aria-hidden="true" className="ep-card" style={{ minHeight: CARD_MIN_HEIGHT, background: 'var(--surface2)', opacity: 0.5 + i * 0.08 }} />
          ))}
        </div>
      ) : (
        <ul aria-label="À traiter" style={{ ...grid, listStyle: 'none', padding: 0 }}>
          {CARDS.filter((c) => data[c.key] !== null).map((c) => (
            <li key={c.key}>
              <Link href={c.href} className="ep-card" style={card}>
                <span style={{ display: 'block', fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.12em', color: 'var(--muted2)' }}>{c.label}</span>
                <span style={{ display: 'block', fontFamily: 'var(--font-display)', fontSize: 'clamp(28px, 4vw, 40px)', lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>{nf.format(data[c.key] as number)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// Equal tracks: auto-fill (not auto-fit) keeps a short last row at the same card width, 1fr rows make every row as
// tall as the tallest card, and the shared min-height fits a label on two lines, so one or two lines never resize a card.
const CARD_MIN_HEIGHT = 112;
const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gridAutoRows: '1fr', gap: 12, margin: '0 0 28px' } as const;
const card = {
  display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 6, boxSizing: 'border-box', height: '100%',
  minHeight: CARD_MIN_HEIGHT, padding: '14px 16px', color: 'inherit', textDecoration: 'none',
} as const;
