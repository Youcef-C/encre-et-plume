'use client';

// DR-2 FE-4 — "Filtrer" sidebar. Replica of the redesign DÉCOUVRIR aside (Plateforme - Ecrans, p1):
// search field, GENRE / STATUT / PUBLIC checklists, ÉTIQUETTES genre field, « Tout effacer ».
//
// Controlled, immediate-apply (round 2): every interaction calls `onChange(next)`; `onReset()` resets
// to EMPTY_FILTERS. Search auto-applies debounced.
// Redesign deviations (recorded in the report): no per-option counts (the API returns none); STATUT
// has no « En pause » (no such status); PUBLIC keeps the real facets (Tout public / Mature / 18+, not
// 12+ / 16+); FORMAT, LONGUEUR and LANGUE stay as extra groups in the same checklist style; the sort
// moved to the « Trier » menu in the catalogue header. Single-select facets (statut, longueur) are
// exclusive checkboxes: ticking one replaces the other, ticking the checked one clears it.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  catalogGenreLabel,
  CATALOG_FORMATS,
  CATALOG_LANGUAGES,
  CATALOG_LONGUEURS,
  CATALOG_PUBLICS,
  resolveGenreId,
  type CatalogQuery,
  type CatalogStatut,
} from '@encre-et-plume/shared';
import { STATUT_LABELS, LONGUEUR_LABELS, PUBLIC_LABELS, PUBLIC_ALL_LABEL, REPEREES_LABEL } from '../../lib/catalog';
import GenreSuggestInput from '../GenreSuggestInput';
import GenreChip from '../GenreChip';
import OnBrandCheckbox from '../form/OnBrandCheckbox';

const SEARCH_DEBOUNCE_MS = 350;

/** The GENRE checklist the redesign draws; every other vocabulary genre goes through ÉTIQUETTES. */
const LISTED_GENRES = ['seinen', 'shonen', 'josei', 'slice-of-life'] as const;
/** Redesign order: « En cours » first. */
const STATUT_ORDER: CatalogStatut[] = ['en-cours', 'complete'];

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

function Group({ title, last, children }: { title: string; last?: boolean; children: ReactNode }) {
  return (
    <div
      role="group"
      aria-label={title}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        borderBottom: last ? undefined : '1px solid var(--line)',
        paddingBottom: last ? undefined : 14,
      }}
    >
      <div className="ep-label" style={{ marginBottom: 0 }}>
        {title}
      </div>
      <div className="ep-decouvrir-options" style={{ fontSize: 12 }}>
        {children}
      </div>
    </div>
  );
}

function Check({ label, checked, onToggle }: { label: string; checked: boolean; onToggle: () => void }) {
  return <OnBrandCheckbox label={label} checked={checked} onChange={onToggle} style={{ width: '100%' }} />;
}

export default function FilterSidebar({
  filters,
  onChange,
  onReset,
  canScout = false,
}: {
  filters: CatalogQuery;
  onChange: (next: CatalogQuery) => void;
  onReset: () => void;
  /** Task 24: a publisher or an admin also filters on their own « À repérer » picks. */
  canScout?: boolean;
}) {
  const [searchText, setSearchText] = useState(filters.q ?? '');
  const filtersRef = useRef(filters);
  filtersRef.current = filters;

  // Resync local search text when filters.q changes externally (back/forward nav, Tout effacer).
  useEffect(() => {
    setSearchText(filters.q ?? '');
  }, [filters.q]);

  // Debounced auto-apply: no submit button, fires ~350ms after the last keystroke.
  useEffect(() => {
    const id = setTimeout(() => {
      const q = searchText.trim() || undefined;
      if (q !== filtersRef.current.q) onChange({ ...filtersRef.current, q, page: 1 });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchText]);

  function apply(next: Partial<CatalogQuery>) {
    onChange({ ...filters, ...next, page: 1 });
  }

  function addGenre(fr: string) {
    const id = resolveGenreId(fr);
    if (!id || filters.genre.includes(id)) return;
    apply({ genre: [...filters.genre, id] });
  }

  function removeGenre(id: string) {
    apply({ genre: filters.genre.filter((g) => g !== id) });
  }

  const tagGenres = filters.genre.filter((id) => !(LISTED_GENRES as readonly string[]).includes(id));

  return (
    <aside
      className="ep-decouvrir-sidebar"
      style={{
        flexShrink: 0,
        background: 'var(--surface)',
        borderRadius: 4,
        padding: 18,
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
      }}
    >
      <div style={{ fontFamily: 'var(--font-display)', fontSize: 20, textTransform: 'uppercase' }}>Filtrer</div>
      <input
        className="ep-input"
        aria-label="Titre, auteur…"
        placeholder="Titre, auteur…"
        value={searchText}
        onChange={(e) => setSearchText(e.target.value)}
        style={{ fontSize: 12 }}
      />

      <div className="ep-decouvrir-groups" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {/* Task 24 (induced, not drawn): the publisher's own picks, first so the dashboard link lands on it. */}
        {canScout && (
          <Group title="Édition">
            <Check label={REPEREES_LABEL} checked={!!filters.reperees} onToggle={() => apply({ reperees: filters.reperees ? undefined : true })} />
          </Group>
        )}

        <Group title="Genre">
          {LISTED_GENRES.map((id) => (
            <Check
              key={id}
              label={catalogGenreLabel(id)}
              checked={filters.genre.includes(id)}
              onToggle={() => apply({ genre: toggle(filters.genre, id) })}
            />
          ))}
        </Group>

        <Group title="Statut">
          {STATUT_ORDER.map((statut) => (
            <Check
              key={statut}
              label={STATUT_LABELS[statut]}
              checked={filters.statut === statut}
              onToggle={() => apply({ statut: filters.statut === statut ? undefined : statut })}
            />
          ))}
        </Group>

        <Group title="Public">
          {/* "Tout public" = nothing selected; ticking it clears the PUBLIC facet (round 2b). */}
          <Check label={PUBLIC_ALL_LABEL} checked={filters.public.length === 0} onToggle={() => apply({ public: [] })} />
          {CATALOG_PUBLICS.map((pub) => (
            <Check
              key={pub}
              label={PUBLIC_LABELS[pub]}
              checked={filters.public.includes(pub)}
              onToggle={() => apply({ public: toggle(filters.public, pub) })}
            />
          ))}
        </Group>

        <Group title="Format">
          {CATALOG_FORMATS.map((format) => (
            <Check
              key={format}
              label={format}
              checked={filters.format.includes(format)}
              onToggle={() => apply({ format: toggle(filters.format, format) })}
            />
          ))}
        </Group>

        <Group title="Longueur">
          {CATALOG_LONGUEURS.map((longueur) => (
            <Check
              key={longueur}
              label={LONGUEUR_LABELS[longueur]}
              checked={filters.longueur === longueur}
              onToggle={() => apply({ longueur: filters.longueur === longueur ? undefined : longueur })}
            />
          ))}
        </Group>

        <Group title="Langue">
          {CATALOG_LANGUAGES.map((langue) => (
            <Check
              key={langue}
              label={langue}
              checked={filters.langue.includes(langue)}
              onToggle={() => apply({ langue: toggle(filters.langue, langue) })}
            />
          ))}
        </Group>

        <Group title="Étiquettes" last>
          {tagGenres.length > 0 && (
            <div className="ep-decouvrir-span" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {tagGenres.map((id) => (
                <GenreChip key={id} label={catalogGenreLabel(id)} onRemove={() => removeGenre(id)} />
              ))}
            </div>
          )}
          <div className="ep-decouvrir-span ep-decouvrir-genre-field">
            <GenreSuggestInput
              ariaLabel="Ajouter un genre"
              placeholder="Genre…"
              autoFocus={false}
              onCancel={() => {}}
              onAdd={addGenre}
              onRemoveLast={() => tagGenres.length > 0 && removeGenre(tagGenres[tagGenres.length - 1])}
            />
          </div>
        </Group>
      </div>

      <button
        type="button"
        onClick={onReset}
        style={{
          textAlign: 'center',
          fontSize: 12,
          fontWeight: 700,
          color: 'var(--muted)',
          padding: 8,
          background: 'none',
          border: 'none',
          cursor: 'pointer',
          fontFamily: 'inherit',
        }}
      >
        Tout effacer
      </button>
    </aside>
  );
}
