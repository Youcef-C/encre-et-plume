'use client';

// AD-10: the action log table shared by « Mon activité » (own log) and the staff « Journal d'activité ».
// Not drawn in the redesign: the admin console's flat card + table idiom (UsersAdmin), a real table at every
// width (it reflows under 640px, actionLog.css). Filters auto-apply; newest first; one page at a time.
import { useState } from 'react';
import Link from 'next/link';
import {
  ACTION_DETAIL_LABEL,
  ACTION_TARGET_LABEL,
  ACTION_TYPE_LABEL,
  ACTION_TYPES,
  APPEAL_STATUS_LABEL,
  CONTRACT_STATUS_LABEL,
  EDITOR_VERIFICATION_STATUS_LABEL,
  SANCTION_LEVEL_LABEL,
  SUPPORT_STATUS_LABELS,
  OVERSIGHT_MOTIVE_LABEL,
  type ActionLogPage,
  type ActionLogQuery,
  type ActionType,
  type UserActionLogItem,
  type UserRole,
} from '@encre-et-plume/shared';
import { useFetchState } from '../../lib/useFetchState';
import { fmtDateTime } from '../../lib/sanctions';
import { ROLE_LABELS } from '../../lib/role';
import OnBrandSelect from '../form/OnBrandSelect';
import './actionLog.css';

const label = (map: Record<string, string>, v: unknown) => (typeof v === 'string' ? (map[v] ?? null) : null);

/** The one French line a mirrored audit record carries (its sub-action, level or status). */
export function actionDetail(i: UserActionLogItem): string | null {
  const m = i.metadata ?? {};
  switch (i.action) {
    case 'role_change':
      return `${ROLE_LABELS[m['oldRole'] as UserRole] ?? ''} → ${ROLE_LABELS[m['newRole'] as UserRole] ?? ''}`;
    case 'report_action':
    case 'moderation':
    case 'contest_action':
    case 'article_action':
      return label(ACTION_DETAIL_LABEL[i.action] ?? {}, m['action']);
    case 'group_change':
      return label(ACTION_DETAIL_LABEL.group_change ?? {}, m['kind']);
    case 'sanction_issued':
    case 'sanction_lifted':
      return label(SANCTION_LEVEL_LABEL, m['level']);
    case 'appeal_decided':
      return label(APPEAL_STATUS_LABEL, m['status']);
    case 'editor_verification_decided':
      return label(EDITOR_VERIFICATION_STATUS_LABEL, m['status']);
    case 'contract_status':
      return label(CONTRACT_STATUS_LABEL, m['status']);
    case 'support_ticket_action':
      return m['kind'] === 'status'
        ? `Statut : ${label(SUPPORT_STATUS_LABELS, m['from']) ?? ''} → ${label(SUPPORT_STATUS_LABELS, m['to']) ?? ''}`
        : label(ACTION_DETAIL_LABEL.support_ticket_action ?? {}, m['kind']);
    case 'message_oversight_view': {
      const motive = label(OVERSIGHT_MOTIVE_LABEL, m['motive']);
      return [label(ACTION_DETAIL_LABEL.message_oversight_view ?? {}, i.targetType === 'account' ? 'list' : m['type']), motive && `motif : ${motive}`].filter(Boolean).join(', ') || null;
    }
    case 'house_name_decided': // Task 35
      return `${label(ACTION_DETAIL_LABEL.house_name_decided ?? {}, m['action']) ?? ''} : ${String(m['from'] ?? '')} → ${String(m['to'] ?? '')}`;
    case 'rights_agreement_updated':
    case 'rights_consented':
      return typeof m['version'] === 'number' ? `Version ${m['version']}` : null; // CS-11
    default:
      return null;
  }
}

// The date inputs give local days; the API takes instants (the whole « Au » day included).
const dayStart = (d: string) => new Date(`${d}T00:00:00`).toISOString();
const dayEnd = (d: string) => new Date(`${d}T23:59:59.999`).toISOString();

/** `caption` names the table; `showCaption` also prints it (the staff view: whose log this is). */
export default function ActionLogTable({ load, caption, showCaption = false }: { load: (q: ActionLogQuery) => Promise<ActionLogPage>; caption: (data: ActionLogPage | null) => string; showCaption?: boolean }) {
  const [page, setPage] = useState(1);
  const [action, setAction] = useState<ActionType | ''>('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const q: ActionLogQuery = { page, ...(action ? { action } : {}), ...(from ? { from: dayStart(from) } : {}), ...(to ? { to: dayEnd(to) } : {}) };
  const { state, data, error, retry } = useFetchState(() => load(q), [page, action, from, to]);
  const notFound = (error as { statusCode?: number } | null)?.statusCode === 404; // staff view: an unknown or erased account
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const name = caption(data);

  return (
    <div>
      <div className="ep-alog-filters">
        <OnBrandSelect
          aria-label="Type d'action"
          value={action}
          onChange={(e) => {
            setAction(e.target.value as ActionType | '');
            setPage(1);
          }}
          style={{ minHeight: 44, minWidth: 240 }}
        >
          <option value="">Toutes les actions</option>
          {ACTION_TYPES.map((t) => (
            <option key={t} value={t}>
              {ACTION_TYPE_LABEL[t]}
            </option>
          ))}
        </OnBrandSelect>
        <label>
          Du
          <input type="date" className="ep-input" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); setPage(1); }} style={{ minHeight: 44 }} />
        </label>
        <label>
          Au
          <input type="date" className="ep-input" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); setPage(1); }} style={{ minHeight: 44 }} />
        </label>
      </div>

      {state === 'error' && notFound ? (
        <div className="ep-card" role="alert" style={{ padding: 17 }}>
          <p style={{ fontWeight: 700, margin: 0 }}>Ce compte n&apos;existe pas ou a été supprimé.</p>
        </div>
      ) : state === 'error' ? (
        <div className="ep-card" role="alert" style={{ padding: 17 }}>
          <p style={{ color: 'var(--red-text)', fontWeight: 700, margin: '0 0 10px' }}>Impossible de charger le journal.</p>
          <button type="button" className="ep-btn-secondary" onClick={retry} style={{ minHeight: 44, padding: '0 16px' }}>
            Réessayer
          </button>
        </div>
      ) : state === 'loading' || !data ? (
        <div role="status" aria-busy="true" aria-label="Chargement du journal" className="ep-skeleton-delayed ep-card" style={{ overflow: 'hidden' }}>
          {[1, 2, 3, 4].map((i) => (
            <div key={i} aria-hidden="true" style={{ height: 48, borderBottom: '1px solid var(--line)', background: 'var(--surface2)', opacity: 0.5 + i * 0.1 }} />
          ))}
        </div>
      ) : data.items.length === 0 ? (
        <div className="ep-card" style={{ padding: 17 }}>
          <p style={{ margin: 0, color: 'var(--muted)', fontWeight: 500 }}>Aucune activité enregistrée.</p>
        </div>
      ) : (
        <div className="ep-card">
          <table className="ep-alog" aria-label={showCaption ? undefined : name}>
            {showCaption && <caption>{name}</caption>}
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Action</th>
                <th scope="col">Cible</th>
                <th scope="col">Détails</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((i) => {
                const detail = actionDetail(i);
                const target = i.targetType ? (ACTION_TARGET_LABEL[i.targetType] ?? null) : null;
                return (
                  <tr key={i.id} className="ep-row-hover">
                    <td data-label="Date">
                      <time dateTime={i.createdAt}>{fmtDateTime(i.createdAt)}</time>
                    </td>
                    <td data-label="Action" style={{ fontWeight: 700 }}>
                      {ACTION_TYPE_LABEL[i.action] ?? i.action}
                    </td>
                    <td data-label="Cible">{target && i.targetHref ? <Link href={i.targetHref}>{target}</Link> : (target ?? <span style={{ color: 'var(--muted2)' }}>Aucune</span>)}</td>
                    <td data-label="Détails">
                      {detail || i.ip || i.userAgent ? (
                        <details>
                          <summary>Détails</summary>
                          <ul style={{ listStyle: 'none', margin: '4px 0 0', padding: 0, display: 'grid', gap: 2, color: 'var(--muted)' }}>
                            {detail && <li>{detail}</li>}
                            {i.ip && <li>Adresse IP : {i.ip}</li>}
                            {i.userAgent && <li>Navigateur : {i.userAgent}</li>}
                          </ul>
                        </details>
                      ) : (
                        <span style={{ color: 'var(--muted2)' }}>Aucun détail</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {data && data.total > data.pageSize && (
        <nav aria-label="Pages du journal" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginTop: 14 }}>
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
    </div>
  );
}
