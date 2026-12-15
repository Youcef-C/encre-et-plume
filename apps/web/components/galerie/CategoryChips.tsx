'use client';

// DR-5 FE-6 — category chip row. Redesign P6: single-select toggles, 12px/700, 4px radius;
// active = red primary, inactive = surface + 1px line (the shared button intent classes).
// DR-12 iter2 (FE-8): the trailing "Collections" chip toggles the FE view mode (collectionsMode)
// rather than a GalleryCategoryKey — selecting any other chip clears it (single-active preserved).
import { CATEGORY_CHIPS, COLLECTIONS_CHIP_KEY, type GalerieFilters } from '../../lib/gallery';

export default function CategoryChips({
  filters,
  onChange,
}: {
  filters: GalerieFilters;
  onChange: (next: GalerieFilters) => void;
}) {
  return (
    <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
      {CATEGORY_CHIPS.map((chip) => {
        const isCollections = chip.key === COLLECTIONS_CHIP_KEY;
        const active = isCollections
          ? !!filters.collectionsMode
          : !filters.collectionsMode && filters.category === chip.key;
        const next: GalerieFilters = isCollections
          ? { ...filters, collectionsMode: true, category: undefined, page: 1 }
          : { ...filters, category: chip.key as GalerieFilters['category'], collectionsMode: false, page: 1 };
        return (
          <button
            key={chip.label}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(next)}
            className={`ep-chip-toggle ${active ? 'ep-btn-primary' : 'ep-btn-secondary'}`}
            style={{ fontSize: 12, padding: '6px 11px' }}
          >
            {chip.label}
          </button>
        );
      })}
    </div>
  );
}
