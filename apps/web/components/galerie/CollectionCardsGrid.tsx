// DR-12 iter2 (FE-8) — Galerie "Collections" view: browse collection œuvres as cards. Each card is a
// single focusable <Link> to the collection Œuvre page. The redesign draws no frame for this view: it
// reuses the P6 grid (same columns/gap as the illustrations) and the redesign's collection-card idiom
// (3:4 hatched cover closed by a 2px ink rule, as in P19's Collections box).
import Link from 'next/link';
import type { CollectionCard } from '@encre-et-plume/shared';
import { coverStyle } from '../../lib/cover';
import { formatLikeCount } from '../../lib/home';
import { HeartIcon } from '../icons';
import Parts from '../Parts';

export type CollectionCardsGridState = 'loading' | 'empty' | 'error' | 'ready';

export default function CollectionCardsGrid({
  state,
  items,
  onRetry,
}: {
  state: CollectionCardsGridState;
  items: CollectionCard[];
  onRetry: () => void;
}) {
  if (state === 'loading') {
    return (
      <div role="status" aria-label="Chargement des collections…" className="ep-skeleton-delayed ep-gal-grid">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} style={{ aspectRatio: '3 / 4', background: 'var(--chip)', borderRadius: 4, opacity: 0.5 }} />
        ))}
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div role="alert" style={{ padding: '30px 0', textAlign: 'center' }}>
        <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, marginBottom: 12 }}>
          Impossible de charger les collections. Veuillez réessayer.
        </p>
        <button type="button" onClick={onRetry} className="ep-btn-primary">
          Réessayer
        </button>
      </div>
    );
  }

  if (state === 'empty' || items.length === 0) {
    return (
      <div style={{ padding: '30px 0', textAlign: 'center' }}>
        <p style={{ color: 'var(--muted)', fontSize: 14 }}>Aucune collection</p>
      </div>
    );
  }

  return (
    <div className="ep-gal-grid">
      {items.map((c) => (
        <Link
          key={c.id}
          href={`/oeuvre/${c.slug}`}
          className="ep-gal-tile"
          style={{ display: 'flex', flexDirection: 'column', gap: 7, minWidth: 0, color: 'var(--ink)', textDecoration: 'none' }}
        >
          <span
            aria-hidden="true"
            className="ep-gal-cover"
            style={{ display: 'block', aspectRatio: '3 / 4', border: '1px solid var(--line)', borderBottom: '2px solid var(--ink)', borderRadius: 4, ...coverStyle(c.id, c.cover) }}
          />
          <b style={{ fontSize: 12, overflowWrap: 'anywhere' }}>{c.title}</b>
          <span style={{ fontSize: 11, color: 'var(--muted2)' }}>{c.artistName}</span>
          <Parts
            lead
            style={{ fontSize: 11, color: 'var(--muted2)', fontWeight: 700 }}
            items={[
              `${c.count} illustration${c.count === 1 ? '' : 's'}`,
              'collection',
              <span key="likes"
                aria-label={`${formatLikeCount(c.likeCount)} j'aime`}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 3, verticalAlign: 'middle' }}
              >
                <HeartIcon size={10} style={{ color: 'var(--red-text)' }} />
                {formatLikeCount(c.likeCount)}
              </span>,
            ]}
          />
        </Link>
      ))}
    </div>
  );
}
