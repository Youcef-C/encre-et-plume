'use client';

// DR-5 FE-5 — gallery header. Redesign P6: "Galerie" (Anton 40) + derived count line + red
// "＋ Publier une illustration" CTA on the right. The count stays "N illustrations · N artistes"
// (the API's GallerySummary has no collection count — the redesign's "· 96 collections" is not
// available). CS-1: the CTA deep-links into the "Nouveau projet" wizard's Illustration branch
// (/creer?type=illustration); anonymous -> /connexion?redirect=… (auth gate).
import Link from 'next/link';
import type { GallerySummary } from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import Parts from '../Parts';

const CREATE_ILLUSTRATION_ROUTE = '/creer?type=illustration';

export default function GalerieHeader({ summary }: { summary: GallerySummary }) {
  const { account, loading } = useSession();
  // While the session loads the signed-in target is shown: /creer redirects a visitor itself once resolved.
  const ctaHref = account || loading ? CREATE_ILLUSTRATION_ROUTE : `/connexion?redirect=${encodeURIComponent(CREATE_ILLUSTRATION_ROUTE)}`;

  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 14, flexWrap: 'wrap' }}>
      <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 40, lineHeight: 0.94, textTransform: 'uppercase', margin: 0 }}>Galerie</h1>
      <span aria-live="polite" style={{ fontSize: 14, color: 'var(--muted)' }}>
        <Parts
          peers
          items={[
            <>
              <b>{summary.illustrationCount.toLocaleString('fr-FR')}</b> illustrations
            </>,
            <>
              <b>{summary.artistCount.toLocaleString('fr-FR')}</b> artistes
            </>,
          ]}
        />
      </span>
      <div style={{ flex: 1 }} />
      <Link
        href={ctaHref}
        className="ep-gallery-cta ep-btn-primary"
        style={{ alignSelf: 'center', fontSize: 12, padding: '10px 15px', whiteSpace: 'nowrap', textDecoration: 'none' }}
      >
        ＋ Publier une illustration
      </Link>
    </div>
  );
}
