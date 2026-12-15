'use client';

// DR-5 FE-7 — sort control. Redesign P6 "Tri : tendance ▾": one bordered surface box holding the
// "Tri :" label and a borderless OnBrandSelect (on-brand rule: never a bare native <select>);
// auto-applies on change (no "Appliquer" button). The open listbox is the redesign's « Tri ▾ » menu
// (Tendance / Nouveautés / Populaires).
import type { GalleryQuery, GalleryTri } from '@encre-et-plume/shared';
import { GALLERY_TRIS } from '@encre-et-plume/shared';
import { TRI_LABELS } from '../../lib/gallery';
import OnBrandSelect from '../form/OnBrandSelect';

export default function SortSelect({
  filters,
  onChange,
}: {
  filters: GalleryQuery;
  onChange: (next: GalleryQuery) => void;
}) {
  return (
    <div
      className="ep-gal-sort"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        border: '1px solid var(--line)',
        background: 'var(--surface)',
        borderRadius: 4,
        paddingLeft: 12,
      }}
    >
      <label htmlFor="ep-gallery-tri" style={{ fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap' }}>
        Tri :
      </label>
      <OnBrandSelect
        id="ep-gallery-tri"
        value={filters.tri}
        onChange={(e) => onChange({ ...filters, tri: e.target.value as GalleryTri, page: 1 })}
        style={{ width: 'auto', border: 'none', background: 'transparent', padding: '8px 12px 8px 4px' }}
      >
        {GALLERY_TRIS.map((tri) => (
          <option key={tri} value={tri}>
            {TRI_LABELS[tri]}
          </option>
        ))}
      </OnBrandSelect>
    </div>
  );
}
