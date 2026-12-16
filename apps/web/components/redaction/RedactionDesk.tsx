'use client';

// PE-7: « Modération » (Task 22, was « Rédaction »), the moderation staff's landing. The designers have not defined the scope yet, so this
// is the minimal workspace the story asks for: what waits for the staff, the state of the public catalogue,
// and the consoles they already work in one click away. Counts only, read-only.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { getRedactionOverview } from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';

const nf = new Intl.NumberFormat('fr-FR');

function Card({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="ep-card" style={{ padding: '14px 16px', minWidth: 0 }}>
      <dt style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.12em', color: 'var(--muted2)' }}>{label}</dt>
      <dd style={{ margin: '6px 0 0' }}>
        <span style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(28px, 4vw, 40px)', lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>{value}</span>
        {hint && <span style={{ display: 'block', marginTop: 4, fontSize: 12, color: 'var(--muted)' }}>{hint}</span>}
      </dd>
    </div>
  );
}

const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, margin: '0 0 28px' } as const;
const LINKS = [
  { href: '/admin/signalements', label: 'Signalements', hint: 'Traiter la file des signalements' },
  { href: '/admin/contenus', label: 'Contenus', hint: 'Mettre une œuvre ou une illustration hors ligne, ou la rétablir' },
  { href: '/admin/appels', label: 'Appels de sanctions', hint: 'Trancher les contestations de sanctions' },
] as const;

export default function RedactionDesk() {
  const { state, data: o, retry } = useFetchState(() => getRedactionOverview(), []);

  return (
    <section aria-labelledby="redaction-title" style={{ padding: '60px 28px', maxWidth: 900, margin: '0 auto' }}>
      <div className="ep-eyebrow" style={{ marginBottom: 6 }}>
        Modération
      </div>
      <h1 id="redaction-title" className="ep-page-title" style={{ marginBottom: 16 }}>
        Espace modération
      </h1>

      {state === 'error' ? (
        <div className="ep-card" style={{ padding: 17 }}>
          <p style={{ color: 'var(--red-text)', fontWeight: 700, margin: '0 0 10px' }}>Impossible de charger l’espace modération.</p>
          <button type="button" className="ep-btn-secondary" onClick={retry} style={{ minHeight: 44, padding: '0 16px' }}>
            Réessayer
          </button>
        </div>
      ) : state === 'loading' || !o ? (
        <div role="status" aria-busy="true" aria-label="Chargement de l’espace modération" className="ep-skeleton-delayed" style={grid}>
          {[1, 2, 3].map((i) => (
            <div key={i} aria-hidden="true" className="ep-card" style={{ height: 88, background: 'var(--surface2)', opacity: 0.5 + i * 0.08 }} />
          ))}
        </div>
      ) : (
        <dl aria-label="Chiffres de la modération" style={grid}>
          <Card label="Signalements à traiter" value={nf.format(o.reportsQueued)} />
          <Card label="Œuvres en ligne" value={nf.format(o.worksPublic)} hint={`${nf.format(o.worksNewThisWeek)} cette semaine`} />
          <Card label="Œuvres hors ligne" value={nf.format(o.worksRevoked)} hint="Retirées par la modération" />
        </dl>
      )}

      <nav aria-label="Outils de la modération" style={{ ...grid, margin: '0 0 28px' }}>
        {LINKS.map((l) => (
          <Link key={l.href} href={l.href} className="ep-card" style={{ padding: '14px 16px', minHeight: 44, textDecoration: 'none', color: 'inherit', display: 'block' }}>
            <span style={{ fontWeight: 700 }}>{l.label}</span>
            <span style={{ display: 'block', marginTop: 4, fontSize: 12, color: 'var(--muted)' }}>{l.hint}</span>
          </Link>
        ))}
      </nav>

      <div className="ep-card" style={{ padding: 17 }}>
        <p style={{ fontSize: 14, color: 'var(--muted)', fontWeight: 500, margin: 0 }}>
          Le périmètre de l’espace modération reste à définir. Les outils de modération ci-dessus en attendent la suite.
        </p>
      </div>
    </section>
  );
}
