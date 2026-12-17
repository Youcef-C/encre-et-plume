'use client';

// DR-2 FE-8 — "Découvrir" catalog page composition. Replica of the redesign DÉCOUVRIR screen
// (Plateforme - Ecrans, p1): filter aside · « N œuvres » + CATALOGUE header with « Trier » menu and
// Grille/Liste toggle · FILTRES ACTIFS · cover grid · Actualités / Sélection éditeur rail.
// URL is the source of truth for facet/sort/search filters (F17, shareable/back-navigable);
// pagination ("Afficher plus de résultats") is local component state layered on top — the
// redesign draws no pager, this is an *Inferred* minimal on-brand control (see plan §5 FE-8).
// The Grille/Liste choice is local state too (presentation only, not a filter).
import { useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { CATALOG_TRIS, type CatalogWorkCard, type CatalogQuery, type CatalogTri } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { useSession } from '../../lib/session';
import { useStaffView } from '../../lib/role';
import { parseFilters, filtersToQuery, EMPTY_FILTERS, TRI_LABELS } from '../../lib/catalog';
import { useInfiniteScroll } from '../../lib/useInfiniteScroll';
import { useFetchState } from '../../lib/useFetchState';
import { anchoredPanelStyle, useAnchoredPopover } from '../useAnchoredPopover';
import { CaretDownIcon } from '../icons';
import FilterSidebar from './FilterSidebar';
import ActiveFilters from './ActiveFilters';
import CatalogGrid, { type CatalogGridState, type CatalogView } from './CatalogGrid';
import CatalogRail from './CatalogRail';
import './catalog.css';

const SORT_MENU_WIDTH = 230;

/** « Trier : populaires ▾ » + the redesign's sort menu. Only the three sorts the API implements are
 * listed (the redesign also draws « Mises à jour récentes » and « Alphabétique »). */
function SortMenu({ value, onChange }: { value: CatalogTri; onChange: (tri: CatalogTri) => void }) {
  const [open, setOpen] = useState(false);
  const { rootRef, triggerRef, panelRef, pos } = useAnchoredPopover(
    open,
    (restoreFocus) => {
      setOpen(false);
      if (restoreFocus) triggerRef.current?.focus();
    },
    { width: SORT_MENU_WIDTH },
  );

  return (
    <div ref={rootRef} style={{ position: 'relative', flex: '0 0 auto' }}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="ep-select"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          fontSize: 12,
          fontWeight: 700,
          border: '1px solid var(--line)',
          background: 'var(--surface)',
          color: 'var(--ink)',
          borderRadius: 4,
          padding: '9px 13px',
          whiteSpace: 'nowrap',
          cursor: 'pointer',
          fontFamily: 'inherit',
        }}
      >
        Trier : {TRI_LABELS[value].toLowerCase()}
        <CaretDownIcon size={9} style={{ color: 'var(--muted)' }} />
      </button>
      {open && (
        <div ref={panelRef} role="menu" aria-label="Trier" style={anchoredPanelStyle(pos, SORT_MENU_WIDTH)}>
          {CATALOG_TRIS.map((tri) => (
            <button
              key={tri}
              type="button"
              role="menuitemradio"
              aria-checked={tri === value}
              className="ep-menu-item"
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
                if (tri !== value) onChange(tri);
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 9,
                width: '100%',
                textAlign: 'left',
                padding: '8px 13px',
                border: 'none',
                cursor: 'pointer',
                fontSize: 13,
                fontWeight: tri === value ? 700 : 400,
                fontFamily: 'inherit',
              }}
            >
              {TRI_LABELS[tri]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Grille / Liste segmented toggle (redesign p1). */
function ViewToggle({ value, onChange }: { value: CatalogView; onChange: (view: CatalogView) => void }) {
  const views: { key: CatalogView; label: string }[] = [
    { key: 'grid', label: 'Grille' },
    { key: 'list', label: 'Liste' },
  ];
  return (
    <div role="group" aria-label="Affichage" style={{ display: 'flex', background: 'var(--chip)', borderRadius: 4, padding: 3, flex: '0 0 auto' }}>
      {views.map((v) => {
        const active = v.key === value;
        return (
          <button
            key={v.key}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(v.key)}
            style={{
              padding: '6px 11px',
              background: active ? 'var(--ink)' : 'transparent',
              color: active ? 'var(--paper)' : 'var(--muted)',
              border: 'none',
              borderRadius: 4,
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
              fontFamily: 'inherit',
            }}
          >
            {v.label}
          </button>
        );
      })}
    </div>
  );
}

function useCatalogRail() {
  // Each rail feed is independent — one failing never blanks the others (DR-1 pattern). DR-14 F16:
  // the old `.catch(() => setTrending([]))` swallowed a failure into an empty rail, indistinguishable
  // from "aucune tendance"; the hook now retries a transient failure behind the toast instead.
  const trending = useFetchState(api.getCatalogTrending, []);
  const contest = useFetchState(api.getActiveContest, []);
  const editorPicks = useFetchState(api.getCatalogEditorPick, []);

  return {
    trending: trending.data ?? [],
    contest: contest.data ?? null,
    editorPicks: editorPicks.data ?? [],
  };
}

export default function DecouvrirClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { account } = useSession();
  // Task 24: « Repérées » is a publisher / admin filter; anyone else gets the plain catalogue (the API ignores it too).
  const canScout = useStaffView(account)('editor');
  const parsed = parseFilters(new URLSearchParams(searchParams.toString()));
  const filters = canScout ? parsed : { ...parsed, reperees: undefined };
  const facetKey = filtersToQuery({ ...filters, page: 1 }).toString();

  const catalog = useFetchState(() => api.getCatalog(new URLSearchParams(facetKey)), [facetKey]);
  // Pages appended by "Afficher plus de résultats" / the infinite-scroll sentinel. Keyed on the facet
  // so a filter change drops them at render time — no second effect to keep in sync.
  const [appended, setAppended] = useState<{ key: string; items: CatalogWorkCard[]; page: number } | null>(null);
  const extra = appended?.key === facetKey ? appended : null;

  const items = catalog.data ? [...catalog.data.items, ...(extra?.items ?? [])] : [];
  const total = catalog.data?.total ?? 0;
  const page = extra?.page ?? catalog.data?.page ?? 1;
  const totalPages = catalog.data?.totalPages ?? 1;
  const gridState: CatalogGridState =
    catalog.state === 'loading' ? 'loading' : catalog.state === 'error' ? 'error' : items.length === 0 ? 'empty' : 'ready';

  const rail = useCatalogRail();
  const [view, setView] = useState<CatalogView>('grid');

  // FE-12: "＋ Poster une œuvre" is creator-only. Reuse the D-FE1 gate — the account's profile carries
  // creatorRoles; the button renders nothing for anonymous/loading/non-creator visitors (D25). The
  // publish flow re-enforces the gate server-side, so this is presentation only.
  const [isCreator, setIsCreator] = useState(false);

  useEffect(() => {
    if (!account?.slug) {
      setIsCreator(false);
      return;
    }
    let cancelled = false;
    api
      .getProfile(account.slug)
      .then((p) => !cancelled && setIsCreator((p.creatorRoles ?? []).length > 0))
      .catch(() => !cancelled && setIsCreator(false));
    return () => {
      cancelled = true;
    };
  }, [account?.slug]);

  const navigate = useCallback(
    (next: CatalogQuery) => {
      const query = filtersToQuery(next).toString();
      router.push(`/decouvrir${query ? `?${query}` : ''}`);
    },
    [router],
  );

  const loadMore = useCallback(async () => {
    const query = new URLSearchParams(facetKey);
    query.set('page', String(page + 1));
    const res = await api.getCatalog(query);
    setAppended((prev) => ({
      key: facetKey,
      items: [...(prev?.key === facetKey ? prev.items : []), ...res.items],
      page: res.page,
    }));
  }, [facetKey, page]);

  const hasMore = gridState === 'ready' && page < totalPages;
  const sentinelRef = useInfiniteScroll(loadMore, hasMore);

  return (
    <div className="ep-decouvrir" style={{ maxWidth: 1280, margin: '0 auto' }}>
      <FilterSidebar filters={filters} onChange={navigate} onReset={() => navigate(EMPTY_FILTERS)} canScout={canScout} />

      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="ep-decouvrir-head" style={{ display: 'flex', alignItems: 'flex-end', gap: 16 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div className="ep-eyebrow" aria-live="polite">
              {total} {total > 1 ? 'œuvres' : 'œuvre'}
            </div>
            <h1 className="ep-page-title">Catalogue</h1>
          </div>
          <div style={{ flex: 1 }} />
          {/* FE-12: creator-only « Poster une œuvre » — not drawn by the redesign, kept (real feature). */}
          {isCreator && (
            <button type="button" onClick={() => router.push('/creer')} className="ep-btn-primary" style={{ flex: '0 0 auto', whiteSpace: 'nowrap' }}>
              ＋ Poster une œuvre
            </button>
          )}
          <SortMenu value={filters.tri} onChange={(tri) => navigate({ ...filters, tri, page: 1 })} />
          <ViewToggle value={view} onChange={setView} />
        </div>

        <ActiveFilters filters={filters} onChange={navigate} />

        <CatalogGrid
          state={gridState}
          items={items}
          view={view}
          onReset={() => navigate(EMPTY_FILTERS)}
          onRetry={catalog.retry}
        />

        {hasMore && (
          <div style={{ textAlign: 'center', marginTop: 8 }}>
            {/* Auto-load sentinel — the observer fires loadMore when it enters view; the button below
                stays as an accessible / no-JS fallback. */}
            <div ref={sentinelRef} aria-hidden="true" style={{ height: 1 }} />
            <button type="button" onClick={loadMore} className="ep-btn-secondary">
              Afficher plus de résultats
            </button>
          </div>
        )}
      </div>

      <CatalogRail contest={rail.contest} trending={rail.trending} editorPicks={rail.editorPicks} />
    </div>
  );
}
