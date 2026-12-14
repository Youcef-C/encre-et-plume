'use client';

import type { PortfolioItemResponse } from '@encre-et-plume/shared';
import { getProfilePortfolio } from '../lib/api';
import { useFetchState } from '../lib/useFetchState';

type Props = { slug: string };

// F-5 / P8 — portfolio tiles, drawn like the redesign's illustration grid (square image, caption
// under it), with loading / empty / error states. Lives in the profile's « Illustrations » tab.
export default function PortfolioGrid({ slug }: Props) {
  const feed = useFetchState(() => getProfilePortfolio(slug), [slug]);
  const items: PortfolioItemResponse[] | null = feed.data;

  if (feed.state === 'loading') {
    return (
      <div role="status" aria-label="Chargement du portfolio…" className="ep-skeleton-delayed pp-ill-grid">
        {[0, 1, 2].map((i) => (
          <div key={i} aria-hidden="true" className="pp-ill-thumb" style={{ background: 'var(--chip)', opacity: 0.5 }} />
        ))}
      </div>
    );
  }

  // F16: this block used to offer no way to retry, unlike every sibling error block.
  if (feed.state === 'error') {
    return (
      <div role="alert" className="pp-card" style={{ alignItems: 'center', textAlign: 'center' }}>
        <p style={{ color: 'var(--red-text)', fontSize: 13, fontWeight: 700, margin: 0 }}>
          Impossible de charger le portfolio. Veuillez réessayer.
        </p>
        <button type="button" onClick={feed.retry} className="ep-btn-primary">
          Réessayer
        </button>
      </div>
    );
  }

  if (!items || items.length === 0) {
    return <p className="pp-empty">Aucune œuvre pour l&apos;instant.</p>;
  }

  return (
    <div className="pp-ill-grid" aria-label="Portfolio">
      {items.map((item) => (
        <figure key={item.id} className="pp-ill" style={{ margin: 0 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={item.image}
            alt={item.caption ?? 'Illustration du portfolio'}
            className="pp-ill-thumb"
            style={{ background: 'var(--thumb)' }}
          />
          {item.caption && (
            <figcaption>
              <b>{item.caption}</b>
            </figcaption>
          )}
        </figure>
      ))}
    </div>
  );
}
