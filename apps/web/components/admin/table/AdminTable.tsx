'use client';

// AD-1: the shared admin management table (server-side search, sort, filters, pagination, bulk actions,
// CSV export). All state is in the URL (see useAdminListState); the server contract is admin-list.ts.
import Link from 'next/link';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ADMIN_LIST_SIZES, type AdminListResponse } from '@encre-et-plume/shared';
import { adminExportUrl, adminList } from '../../../lib/api';
import { useFetchState } from '../../../lib/useFetchState';
import OnBrandSelect from '../../form/OnBrandSelect';
import OnBrandMultiSelect from '../../form/OnBrandMultiSelect';
import OnBrandCheckbox from '../../form/OnBrandCheckbox';
import OverflowMenu from '../../OverflowMenu';
import Parts from '../../Parts';
import { CaretDownIcon, DownloadIcon, FilterIcon, SearchIcon, XIcon } from '../../icons';
import { anchoredPanelStyle, useAnchoredPopover } from '../../useAnchoredPopover';
import { useAdminListState } from './useAdminListState';
import './admin-table.css';

export interface AdminColumn<T> {
  key: string;
  label: string;
  sortable?: boolean;
  /** Optional cap (px) for this column's cells; default 260 from the stylesheet. */
  maxWidth?: number;
  /** Right-aligns the header and cells (numeric columns). */
  align?: 'right';
  render: (row: T) => ReactNode;
}

export type AdminFilter = {
  key: string;
  label: string;
  kind: 'select' | 'multi' | 'yesno' | 'daterange';
  options?: { value: string; label: string }[];
};

export interface AdminBulkAction<T> {
  label: string;
  intent: 'secondary' | 'danger' | 'success' | 'primary';
  onRun: (rows: T[], done: () => void) => void;
}

const YESNO = [
  { value: 'yes', label: 'Oui' },
  { value: 'no', label: 'Non' },
];

// The visible box stays 14 px; the wrapping label is the 44x44 hit area.
function Check(props: React.ComponentProps<typeof OnBrandCheckbox>) {
  return (
    <label className="adm-check" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}>
      <OnBrandCheckbox {...props} />
    </label>
  );
}

/** Plain-text cell content doubles as its own tooltip (cells are one line with an ellipsis). */
const textOf = (n: ReactNode) => (typeof n === 'string' || typeof n === 'number' ? String(n) : undefined);

export default function AdminTable<T extends { id: string }>(props: {
  path: string;
  title: string;
  countLabel: (n: number) => string;
  columns: AdminColumn<T>[];
  filters?: AdminFilter[];
  searchPlaceholder?: string;
  rowActions?: (row: T, close: () => void) => ReactNode;
  bulkActions?: AdminBulkAction<T>[];
  rowHref?: (row: T) => string;
  empty: string;
  canExport?: boolean;
  refreshKey?: number;
  /** Filters the page owns (a person, a purpose): always sent, never in the table's URL state. */
  fixed?: Record<string, string>;
  /** Page-owned URL keys that must not be read as filters. */
  ignoreKeys?: readonly string[];
  /** Called with each loaded page (a heading that names the list's subject). */
  onLoaded?: (r: AdminListResponse<T>) => void;
  /** Replaces the generic error on a 404 (the list's subject does not exist). */
  notFound?: string;
  /** Page actions at the end of the toolbar (Task 26 « Ajouter un compte »). */
  toolbar?: ReactNode;
}) {
  const { path, columns, filters = [], bulkActions = [], rowHref, rowActions } = props;
  const st = useAdminListState(props.ignoreKeys);
  const params = props.fixed ? { ...st.params, filters: { ...st.params.filters, ...Object.fromEntries(Object.entries(props.fixed).map(([k, v]) => [k, [v]])) } } : st.params;
  const [selected, setSelected] = useState<string[]>([]);
  // Row context menu (right click, ContextMenu key, Shift+F10): one shared menu at a viewport point.
  const [ctx, setCtx] = useState<{ row: T; x: number; y: number; el: HTMLElement } | null>(null);

  const paramsKey = JSON.stringify(params);
  const list = useFetchState(
    () => adminList<T>(path, params),
    [path, paramsKey, props.refreshKey],
  );
  const onLoaded = useRef(props.onLoaded);
  onLoaded.current = props.onLoaded;
  useEffect(() => {
    if (list.data) onLoaded.current?.(list.data);
  }, [list.data]);
  // Keep the previous page on screen while the next one loads, so header controls stay mounted and focused.
  const lastData = useRef(list.data);
  if (list.data) lastData.current = list.data;
  const shown = list.data ?? lastData.current;
  const items = shown?.items ?? [];

  // Selection never outlives the query that produced it.
  useEffect(() => setSelected([]), [paramsKey, props.refreshKey]);

  const chosen = items.filter((r) => selected.includes(r.id));
  const allOn = items.length > 0 && chosen.length === items.length;
  const done = () => {
    setSelected([]);
    list.retry();
  };

  const filterValue = (key: string) => params.filters[key] ?? [];
  const selectable = bulkActions.length > 0 || Boolean(props.canExport);
  const hasCols = selectable;
  const pages = shown ? Math.max(1, Math.ceil(shown.total / shown.size)) : 1;
  const sortable = columns.filter((c) => c.sortable);

  const fmtDate = (d: string) => d.split('-').reverse().join('/');
  // One chip per active filter ("Rôle : Édition, Modération"); the badge counts the same list.
  const active = filters.flatMap((f) => {
    let text = '';
    if (f.kind === 'daterange') {
      const from = filterValue(f.key + 'From')[0];
      const to = filterValue(f.key + 'To')[0];
      if (from && to) text = `du ${fmtDate(from)} au ${fmtDate(to)}`;
      else if (from) text = `à partir du ${fmtDate(from)}`;
      else if (to) text = `jusqu'au ${fmtDate(to)}`;
    } else {
      const opts = f.kind === 'yesno' ? YESNO : (f.options ?? []);
      text = filterValue(f.key)
        .map((v) => opts.find((o) => o.value === v)?.label ?? v)
        .join(', ');
    }
    return text ? [{ f, text, keys: f.kind === 'daterange' ? [f.key + 'From', f.key + 'To'] : [f.key] }] : [];
  });

  function filterControl(f: AdminFilter) {
    if (f.kind === 'multi')
      return (
        <div key={f.key} className="adm-field adm-field-multi">
          <span aria-hidden>{f.label}</span>
          <OnBrandMultiSelect
            label={f.label}
            options={f.options ?? []}
            values={filterValue(f.key)}
            onChange={(v) => st.setFilter(f.key, v)}
          />
        </div>
      );
    if (f.kind === 'daterange')
      return (
        <fieldset key={f.key} className="adm-field adm-range">
          <legend>{f.label}</legend>
          {(['From', 'To'] as const).map((s) => (
            <label key={s}>
              {s === 'From' ? 'Du' : 'Au'}
              <input
                type="date"
                className="ep-input"
                value={filterValue(f.key + s)[0] ?? ''}
                onChange={(e) => st.setFilter(f.key + s, e.target.value ? [e.target.value] : [])}
              />
            </label>
          ))}
        </fieldset>
      );
    const options = f.kind === 'yesno' ? YESNO : (f.options ?? []);
    return (
      <div key={f.key} className="adm-field">
        <span aria-hidden>{f.label}</span>
        <OnBrandSelect
          style={{ minHeight: 36 }}
          aria-label={f.label}
          value={filterValue(f.key)[0] ?? ''}
          onChange={(e) => st.setFilter(f.key, e.target.value ? [e.target.value] : [])}
        >
          <option value="">Tous</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </OnBrandSelect>
      </div>
    );
  }

  // Filter panel: anchored under « Filtres » (fixed, top layer, re-placed on scroll/resize; a bottom sheet under 768px).
  const [panelOpen, setPanelOpen] = useState(false);
  const pop = useAnchoredPopover(panelOpen, (restore) => {
    setPanelOpen(false);
    if (restore) pop.triggerRef.current?.focus();
  }, { width: 400, align: 'start' });
  const searchId = useId();

  let body: ReactNode;
  if (list.state === 'error' && props.notFound && (list.error as { statusCode?: number } | null)?.statusCode === 404) {
    body = (
      <div className="adm-state" role="alert">
        <p>{props.notFound}</p>
      </div>
    );
  } else if (list.state === 'error') {
    const bad = (list.error as { statusCode?: number } | null)?.statusCode === 400;
    body = (
      <div className="adm-state" role="alert">
        <p>{bad ? 'Ces filtres ne sont pas valides.' : 'Impossible de charger la liste.'}</p>
        {bad ? (
          <button type="button" className="ep-btn-compact ep-btn-compact--secondary" onClick={st.reset}>
            Réinitialiser les filtres
          </button>
        ) : (
          <button type="button" className="ep-btn-compact ep-btn-compact--secondary" onClick={list.retry}>
            Réessayer
          </button>
        )}
      </div>
    );
  } else if (!shown) {
    body = <div className="adm-state" role="status">Chargement…</div>;
  } else if (items.length === 0) {
    body = <div className="adm-state">{props.empty}</div>;
  } else {
    body = (
      <div className="adm-scroll">
      <table className={rowHref ? 'adm-table adm-clickable' : 'adm-table'}>
        <thead className="adm-head">
          <tr>
            {selectable && (
              <th style={{ width: 36 }}>
                <Check
                  aria-label="Tout sélectionner"
                  checked={allOn}
                  onChange={() => setSelected(allOn ? [] : items.map((r) => r.id))}
                />
              </th>
            )}
            {columns.map((c) => (
              <th
                key={c.key}
                scope="col"
                className="adm-th"
                style={c.align ? { textAlign: c.align } : undefined}
                aria-sort={
                  c.sortable && params.sort === c.key
                    ? params.dir === 'desc'
                      ? 'descending'
                      : 'ascending'
                    : undefined
                }
              >
                {c.sortable ? (
                  <button type="button" className="adm-sort" onClick={() => st.toggleSort(c.key)}>
                    {c.label}
                    {params.sort === c.key && (
                      <span aria-hidden style={{ display: 'inline-flex', transform: params.dir === 'asc' ? 'rotate(180deg)' : undefined }}>
                        <CaretDownIcon size={12} />
                      </span>
                    )}
                  </button>
                ) : (
                  c.label
                )}
              </th>
            ))}
            {rowActions && <th scope="col" className="adm-act" style={{ width: 72 }}>Actions</th>}
          </tr>
        </thead>
        <tbody>
          {items.map((row) => (
            <tr
              key={row.id}
              tabIndex={rowActions ? 0 : undefined}
              onContextMenu={
                rowActions
                  ? (e) => {
                      // Links and inputs keep the browser's own menu.
                      if ((e.target as HTMLElement).closest('a,input,textarea,select')) return;
                      e.preventDefault();
                      setCtx({ row, x: e.clientX, y: e.clientY, el: e.currentTarget });
                    }
                  : undefined
              }
              onKeyDown={
                rowActions
                  ? (e) => {
                      if (e.target !== e.currentTarget || !(e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) return;
                      e.preventDefault();
                      const r = e.currentTarget.getBoundingClientRect();
                      setCtx({ row, x: r.left + 24, y: r.top + r.height / 2, el: e.currentTarget });
                    }
                  : undefined
              }
            >
              {selectable && (
                <td>
                  <Check
                    aria-label="Sélectionner la ligne"
                    checked={selected.includes(row.id)}
                    onChange={() =>
                      setSelected((s) => (s.includes(row.id) ? s.filter((x) => x !== row.id) : [...s, row.id]))
                    }
                  />
                </td>
              )}
              {columns.map((c, i) => (
                <td key={c.key} className="adm-cell" data-label={c.label} title={textOf(c.render(row))} style={c.maxWidth || c.align ? { maxWidth: c.maxWidth, textAlign: c.align } : undefined}>
                  {i === 0 && rowHref ? (
                    <Link href={rowHref(row)} style={{ color: 'inherit', fontWeight: 700 }}>
                      {c.render(row)}
                    </Link>
                  ) : (
                    c.render(row)
                  )}
                </td>
              ))}
              {rowActions && (
                <td className="adm-act">
                  <OverflowMenu label="Actions">{(close) => rowActions(row, close)}</OverflowMenu>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    );
  }

  return (
    <section className="adm-table-wrap" aria-label={props.title} aria-busy={list.state === 'loading'}>
      <div className="adm-table-bar">
        <h2 style={{ fontSize: 16, margin: 0 }}>{props.title}</h2>
        <div className="adm-search">
          <label htmlFor={searchId} className="adm-sr">{`Rechercher dans ${props.title}`}</label>
          <span aria-hidden className="adm-search-ico"><SearchIcon size={16} /></span>
          <input
            id={searchId}
            type="search"
            className="ep-input"
            placeholder={props.searchPlaceholder ?? 'Rechercher'}
            value={st.q}
            onChange={(e) => st.setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') st.commitQ(st.q);
              else if (e.key === 'Escape' && st.q) {
                e.preventDefault();
                st.commitQ('');
              }
            }}
          />
          {st.q && (
            <button type="button" className="adm-search-clear" aria-label="Effacer la recherche" onClick={() => st.commitQ('')}>
              <XIcon size={14} />
            </button>
          )}
        </div>
        {filters.length > 0 && (
          <div ref={pop.rootRef} className="adm-filters">
            <button
              ref={pop.triggerRef}
              type="button"
              className="ep-btn-compact ep-btn-compact--secondary"
              aria-haspopup="dialog"
              aria-expanded={panelOpen}
              onClick={() => setPanelOpen((o) => !o)}
            >
              <FilterIcon size={14} />
              <span style={{ marginLeft: 6 }}>Filtres</span>
              {active.length > 0 && <span className="adm-badge">{active.length}</span>}
            </button>
            {panelOpen && (
              <div ref={pop.panelRef} role="dialog" aria-label="Filtres" className="adm-filter-panel" style={{ ...anchoredPanelStyle(pop.pos, 400), overflow: 'visible' }}>
                <div className="adm-filter-head">
                  <b>Filtres</b>
                  <button type="button" className="adm-search-clear" aria-label="Fermer les filtres" onClick={() => { setPanelOpen(false); pop.triggerRef.current?.focus(); }}>
                    <XIcon size={14} />
                  </button>
                </div>
                <div className="adm-filter-grid">{filters.map(filterControl)}</div>
                <div className="adm-filter-foot">
                  <button type="button" className="adm-link" onClick={() => st.clearFilters()}>
                    Réinitialiser les filtres
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        {shown && <span className="adm-count">{props.countLabel(shown.total)}</span>}
        {props.canExport && (
          <a className="ep-btn-compact ep-btn-compact--secondary adm-export" href={adminExportUrl(path, params)} download>
            <DownloadIcon size={14} />
            <span style={{ marginLeft: 6 }}>Exporter</span>
          </a>
        )}
        {props.toolbar}
      </div>
      {active.length > 0 && (
        <ul className="adm-chips" aria-label="Filtres actifs">
          {active.map(({ f, text, keys }) => (
            <li key={f.key} className="adm-chip">
              {`${f.label} : ${text}`}
              <button type="button" aria-label={`Retirer le filtre ${f.label}`} onClick={() => st.clearFilters(keys)}>
                <XIcon size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {hasCols && chosen.length > 0 && (
        <div className="adm-bulk" role="region" aria-label="Actions groupées">
          <span style={{ color: 'var(--muted2)' }}>
            <Parts peers items={[<><b>{chosen.length}</b> {chosen.length === 1 ? 'ligne sélectionnée' : 'lignes sélectionnées'}</>]} />
          </span>
          {bulkActions.map((a) => (
            <button
              key={a.label}
              type="button"
              className={`ep-btn-compact ep-btn-compact--${a.intent}`}
              onClick={() => a.onRun(chosen, done)}
            >
              {a.label}
            </button>
          ))}
          {props.canExport && (
            <a
              className="ep-btn-compact ep-btn-compact--secondary adm-bulk-export"
              href={adminExportUrl(path, params, chosen.map((r) => r.id))}
              download
            >
              Exporter la sélection
            </a>
          )}
        </div>
      )}
      <div className="adm-mobile-only adm-bar">
        {sortable.length > 0 && (
          <OnBrandSelect
            style={{ minHeight: 44 }}
            aria-label="Trier par"
            value={params.sort ? `${params.sort}:${params.dir ?? 'asc'}` : ''}
            onChange={(e) => {
              const [k, d] = e.target.value.split(':');
              st.setSort(k || null, d);
            }}
          >
            <option value="">Trier par</option>
            {sortable.flatMap((c) => [
              <option key={c.key + 'a'} value={`${c.key}:asc`}>{`${c.label} (croissant)`}</option>,
              <option key={c.key + 'd'} value={`${c.key}:desc`}>{`${c.label} (décroissant)`}</option>,
            ])}
          </OnBrandSelect>
        )}
        {selectable && items.length > 0 && (
          <OnBrandCheckbox
            style={{ minHeight: 44 }}
            label="Tout sélectionner sur cette page"
            checked={allOn}
            onChange={() => setSelected(allOn ? [] : items.map((r) => r.id))}
          />
        )}
      </div>
      {body}
      {rowActions && (
        <OverflowMenu
          label="Actions"
          anchorPoint={ctx ? { x: ctx.x, y: ctx.y } : null}
          onDismiss={(restore) => {
            if (restore) ctx?.el.focus();
            setCtx(null);
          }}
        >
          {(close) => (ctx ? rowActions(ctx.row, close) : null)}
        </OverflowMenu>
      )}
      <div className="adm-foot">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          Lignes par page
          <OnBrandSelect style={{ minHeight: 44 }} aria-label="Lignes par page" value={String(params.size)} onChange={(e) => st.setSize(Number(e.target.value))}>
            {ADMIN_LIST_SIZES.map((n) => (
              <option key={n} value={String(n)}>
                {n}
              </option>
            ))}
          </OnBrandSelect>
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <button type="button" className="ep-btn-compact ep-btn-compact--secondary" disabled={params.page <= 1} onClick={() => st.setPage(params.page - 1)}>
            Précédent
          </button>
          <span>
            Page {params.page} sur {pages}
          </span>
          <button type="button" className="ep-btn-compact ep-btn-compact--secondary" disabled={params.page >= pages} onClick={() => st.setPage(params.page + 1)}>
            Suivant
          </button>
        </span>
      </div>
    </section>
  );
}
