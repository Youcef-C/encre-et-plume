'use client';

// AD-4: « Contenus » section of the admin console (prototype « CONTENU », drawn with the redesign tokens).
// Published works or illustrations with their moderation state. The « Tous / Visible / Signalé / Masqué »
// filter (data-oeuvrefilter) auto-applies; « Révoquer » / « Rétablir » per row run the same flow as the
// content pages. The API is the authority (RolesGuard): a stale action answers 409 and the list refreshes.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  CONTENT_TYPES,
  CONTENT_VISIBILITY_FILTERS,
  CONTENT_VISIBILITY_LABEL,
  type AdminContentItem,
  type ContentType,
  type ContentVisibilityFilter,
} from '@encre-et-plume/shared';
import { getAdminContent } from '../../lib/api';
import { coverStyle } from '../../lib/cover';
import { useFetchState } from '../../lib/useFetchState';
import Parts from '../Parts';
import Spinner from '../Spinner';
import { useContentModeration } from '../moderation/ContentModeration';

const TYPE_LABEL: Record<ContentType, string> = { work: 'Œuvres', illustration: 'Illustrations' };

/** A labelled group of toggle chips; the selected one carries aria-pressed. */
function Chips<T extends string>({ label, value, options, labels, onChange, dataAttr }: {
  label: string;
  value: T;
  options: readonly T[];
  labels: Record<T, string>;
  onChange: (v: T) => void;
  dataAttr?: Record<string, string>;
}) {
  return (
    <div role="group" aria-label={label} {...dataAttr} style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      {options.map((o) => (
        <button
          key={o}
          type="button"
          aria-pressed={o === value}
          onClick={() => onChange(o)}
          className={`ep-btn-compact ep-btn-compact--${o === value ? 'dark' : 'secondary'}`}
          style={{ minHeight: 44, padding: '0 14px' }}
        >
          {labels[o]}
        </button>
      ))}
    </div>
  );
}

function State({ item }: { item: AdminContentItem }) {
  if (item.state === 'masque') {
    return (
      <div style={{ overflowWrap: 'anywhere' }}>
        <b style={{ color: 'var(--red-text)' }}>{CONTENT_VISIBILITY_LABEL.masque}</b>
        {item.moderation?.motif && <div style={{ color: 'var(--muted)', fontSize: 12 }}>{`Motif : ${item.moderation.motif}`}</div>}
      </div>
    );
  }
  if (item.state === 'signale') {
    const n = item.openReports;
    return <Parts items={[CONTENT_VISIBILITY_LABEL.signale, `${n} ${n > 1 ? 'signalements ouverts' : 'signalement ouvert'}`]} />;
  }
  return <span style={{ color: 'var(--muted)' }}>{CONTENT_VISIBILITY_LABEL.visible}</span>;
}

export default function ContentAdmin() {
  const [type, setType] = useState<ContentType>('work');
  const [filter, setFilter] = useState<ContentVisibilityFilter>('tous');
  const [page, setPage] = useState(1);
  const { state, data, retry } = useFetchState(() => getAdminContent({ type, visibility: filter, page }), [type, filter, page]);
  // The row may leave the current filter: refetch rather than patch it in place.
  const moderation = useContentModeration(type, () => retry());

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  // A decision may have emptied the last page: step back instead of stranding on « Aucun contenu ».
  useEffect(() => {
    if (data && page > 1 && data.items.length === 0) setPage(totalPages);
  }, [data, page, totalPages]);

  return (
    <section aria-labelledby="admin-content-title">
      <h2 id="admin-content-title" className="ep-page-title" style={{ fontSize: 28, marginBottom: 6 }}>
        Contenus
      </h2>
      <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--muted)' }}>Révoquer rend un contenu invisible pour le public, sans le supprimer.</p>

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
        <Chips
          label="Type de contenu"
          value={type}
          options={CONTENT_TYPES}
          labels={TYPE_LABEL}
          onChange={(t) => {
            setType(t);
            setPage(1);
          }}
        />
        <Chips
          label="Filtrer par visibilité"
          value={filter}
          options={CONTENT_VISIBILITY_FILTERS}
          labels={CONTENT_VISIBILITY_LABEL}
          dataAttr={{ 'data-oeuvrefilter': CONTENT_VISIBILITY_LABEL[filter] }}
          onChange={(f) => {
            setFilter(f);
            setPage(1);
          }}
        />
      </div>

      {state === 'error' ? (
        <div className="ep-card" style={{ padding: 17 }}>
          <p style={{ color: 'var(--red-text)', fontWeight: 700, margin: '0 0 10px' }}>Impossible de charger les contenus.</p>
          <button type="button" className="ep-btn-secondary" onClick={retry} style={{ minHeight: 44, padding: '0 16px' }}>
            Réessayer
          </button>
        </div>
      ) : state === 'loading' || !data ? (
        <div role="status" aria-busy="true" aria-label="Chargement des contenus" className="ep-skeleton-delayed ep-card" style={{ overflow: 'hidden' }}>
          {[1, 2, 3, 4].map((i) => (
            <div key={i} aria-hidden="true" style={{ height: 68, borderBottom: '1px solid var(--line)', background: 'var(--surface2)', opacity: 0.5 + i * 0.1 }} />
          ))}
        </div>
      ) : data.items.length === 0 ? (
        <div className="ep-card" style={{ padding: 17 }}>
          <p style={{ margin: 0, color: 'var(--muted)', fontWeight: 500 }}>Aucun contenu</p>
        </div>
      ) : (
        <div className="ep-card" style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--ink)', textAlign: 'left' }}>
                <th scope="col" style={cell}>{type === 'work' ? 'Œuvre' : 'Illustration'}</th>
                <th scope="col" style={cell}>Crédits</th>
                <th scope="col" style={cell}>Statut</th>
                <th scope="col" style={cell}>Action</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => (
                <tr key={item.id} style={{ borderBottom: '1px solid var(--line)' }}>
                  <td style={cell}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 180 }}>
                      <span aria-hidden="true" style={{ width: 34, height: 44, flex: 'none', border: '1px solid var(--line)', borderRadius: 4, ...coverStyle(item.id, item.cover) }} />
                      <Link href={item.path} style={{ fontWeight: 700, overflowWrap: 'anywhere' }}>
                        {item.title}
                      </Link>
                    </span>
                  </td>
                  <td style={{ ...cell, color: 'var(--muted)' }}>{item.creatorNames.join(', ')}</td>
                  <td style={cell}>
                    <State item={item} />
                  </td>
                  <td style={cell}>
                    {item.state === 'masque' ? (
                      <button
                        type="button"
                        className="ep-btn-success"
                        aria-label={`Rétablir, ${item.title}`}
                        aria-disabled={moderation.busyId === item.id}
                        onClick={() => moderation.busyId !== item.id && moderation.restore(item.id)}
                        style={{ minHeight: 44, padding: '0 14px', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                      >
                        {moderation.busyId === item.id && <Spinner />}
                        Rétablir
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="ep-btn-danger-outline"
                        aria-label={`Révoquer, ${item.title}`}
                        onClick={() => moderation.revoke(item.id)}
                        style={{ minHeight: 44, padding: '0 14px', whiteSpace: 'nowrap' }}
                      >
                        Révoquer
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && data.total > data.pageSize && (
        <nav aria-label="Pagination" style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 14 }}>
          <button type="button" className="ep-btn-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)} style={{ minHeight: 44, padding: '0 16px' }}>
            Précédent
          </button>
          <span style={{ fontSize: 13, color: 'var(--muted)' }}>
            Page {data.page} sur {totalPages}
          </span>
          <button type="button" className="ep-btn-secondary" disabled={page >= totalPages} onClick={() => setPage(page + 1)} style={{ minHeight: 44, padding: '0 16px' }}>
            Suivant
          </button>
        </nav>
      )}

      {moderation.element}
    </section>
  );
}

const cell = { padding: '10px 14px', verticalAlign: 'middle' } as const;
