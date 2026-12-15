// DR-5 FE-9 — results grid + loading/empty/error states. Redesign P6: 6 columns at 1280, gap 14
// (reflows 4 → 3 → 2 in galerie.css). Ponytail: uniform square tiles — the card DTO carries no
// image dimensions, so the redesign's mixed 3:4 / 1:1 placeholders can't be honoured per image.
import type { GalleryCategoryKey, GalleryIllustrationCard } from '@encre-et-plume/shared';
import GalleryCard from './GalleryCard';

export type GalleryGridState = 'loading' | 'empty' | 'error' | 'ready';

export default function GalleryGrid({
  state,
  items,
  category,
  onReset,
  onRetry,
  onQuickPreview,
}: {
  state: GalleryGridState;
  items: GalleryIllustrationCard[];
  category: GalleryCategoryKey | undefined;
  onReset: () => void;
  onRetry: () => void;
  onQuickPreview: (id: string) => void;
}) {
  if (state === 'loading') {
    return (
      <div role="status" aria-label="Chargement de la galerie…" className="ep-skeleton-delayed ep-gal-grid">
        {Array.from({ length: 12 }).map((_, i) => (
          <div key={i} style={{ aspectRatio: '1', background: 'var(--chip)', borderRadius: 4, opacity: 0.5 }} />
        ))}
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div role="alert" style={{ padding: '30px 0', textAlign: 'center' }}>
        <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, marginBottom: 12 }}>
          Impossible de charger la galerie. Veuillez réessayer.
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
        <p style={{ color: 'var(--muted)', fontSize: 14, marginBottom: 12 }}>
          {category ? 'Aucune illustration dans cette catégorie.' : 'Aucune illustration pour le moment.'}
        </p>
        <button type="button" onClick={onReset} className="ep-btn-dark">
          Tout voir
        </button>
      </div>
    );
  }

  return (
    <div className="ep-gal-grid">
      {items.map((item) => (
        <GalleryCard key={item.id} illustration={item} onQuickPreview={onQuickPreview} />
      ))}
    </div>
  );
}
