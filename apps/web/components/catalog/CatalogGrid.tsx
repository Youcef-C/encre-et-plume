// DR-2 FE-6 — catalog results (redesign p1): a cover grid (5 columns at the 1280 frame, fewer on
// narrow screens — see catalog.css) or the « Liste » rows, plus loading/empty/error states.
import type { CatalogWorkCard } from '@encre-et-plume/shared';
import CatalogCard from './CatalogCard';

export type CatalogGridState = 'loading' | 'empty' | 'error' | 'ready';
export type CatalogView = 'grid' | 'list';

export default function CatalogGrid({
  state,
  items,
  view = 'grid',
  onReset,
  onRetry,
}: {
  state: CatalogGridState;
  items: CatalogWorkCard[];
  view?: CatalogView;
  onReset: () => void;
  onRetry: () => void;
}) {
  if (state === 'loading') {
    return (
      <div role="status" aria-label="Chargement du catalogue…" className="ep-skeleton-delayed ep-decouvrir-grid">
        {Array.from({ length: 10 }).map((_, i) => (
          <div key={i} style={{ aspectRatio: '3 / 4', background: 'var(--chip)', borderRadius: 4, opacity: 0.6 }} />
        ))}
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div role="alert" style={{ padding: '30px 0', textAlign: 'center' }}>
        <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, marginBottom: 12 }}>
          Impossible de charger le catalogue. Veuillez réessayer.
        </p>
        <button type="button" onClick={onRetry} className="ep-btn-primary">
          Réessayer
        </button>
      </div>
    );
  }

  if (state === 'empty' || items.length === 0) {
    return (
      <div className="ep-card" style={{ padding: '30px 18px', textAlign: 'center' }}>
        <p style={{ color: 'var(--muted)', fontSize: 14, margin: '0 0 12px' }}>Aucun résultat pour ces filtres.</p>
        <button type="button" onClick={onReset} className="ep-btn-dark">
          Réinitialiser
        </button>
      </div>
    );
  }

  if (view === 'list') {
    return (
      <div className="ep-decouvrir-results ep-card" style={{ overflow: 'hidden' }}>
        {items.map((work) => (
          <CatalogCard key={work.id} work={work} layout="list" />
        ))}
      </div>
    );
  }

  return (
    <div className="ep-decouvrir-results ep-decouvrir-grid">
      {items.map((work) => (
        <CatalogCard key={work.id} work={work} />
      ))}
    </div>
  );
}
