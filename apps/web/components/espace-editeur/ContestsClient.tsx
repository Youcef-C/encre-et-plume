'use client';

// PE-6 — « Concours » (/espace-editeur/concours): the editor's own contests and the « Lancer un concours »
// modal. Inferred story, nothing drawn: the Espace édition head and the tendances card + hairline rows.
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { AdminContestDto, OrganizerContestState } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { STATE_LABEL } from '../../lib/contestOrganizer';
import { useFetchState } from '../../lib/useFetchState';
import Parts from '../Parts';
import AdminTable, { type AdminColumn, type AdminFilter } from '../admin/table/AdminTable';
import ContestFormModal from './ContestFormModal';
import './espace-editeur.css';

const date = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });

const FILTERS: AdminFilter[] = [
  { key: 'state', label: 'État', kind: 'multi', options: (Object.keys(STATE_LABEL) as OrganizerContestState[]).map((v) => ({ value: v, label: STATE_LABEL[v] })) },
  { key: 'owner', label: 'Organisateur', kind: 'select', options: [{ value: 'platform', label: 'Plateforme' }, { value: 'editor', label: 'Éditeurs' }] },
  { key: 'deadline', label: 'Date limite', kind: 'daterange' },
  { key: 'created', label: 'Création', kind: 'daterange' },
];
const COLUMNS: AdminColumn<AdminContestDto>[] = [
  { key: 'title', label: 'Titre', sortable: true, render: (c) => <span style={{ overflowWrap: 'anywhere' }}>{c.title}</span> },
  { key: 'owner', label: 'Organisateur', sortable: true, render: (c) => c.owner ?? 'Plateforme' },
  { key: 'state', label: 'État', render: (c) => <b>{STATE_LABEL[c.state]}</b> },
  { key: 'deadline', label: 'Date limite', sortable: true, render: (c) => date(c.deadline) },
  { key: 'entries', label: 'Participations', sortable: true, render: (c) => c.entryCount },
];

/** `staff`: the admin console list (every contest as a paged, sortable, exportable table; platform contests created here). */
export default function ContestsClient({ staff = false }: { staff?: boolean }) {
  const base = staff ? '/admin/concours' : '/espace-editeur/concours';
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // The editor's own contests are a short list; the staff table fetches itself.
  const feed = useFetchState(() => (staff ? Promise.resolve(null) : api.getMyContests()), [staff]);
  const items = feed.data?.items ?? [];

  return (
    <div className="ed-root" style={{ maxWidth: 1280, margin: '0 auto' }}>
      <div className="ed-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
          {!staff && <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: '.09em', textTransform: 'uppercase', color: 'var(--red-text)' }}>Espace édition</div>}
          {staff ? <h2 className="ed-title">Concours</h2> : <h1 className="ed-title">Concours</h1>}
        </div>
        <div className="ed-spacer" />
        <div className="ed-head-actions">
          <button type="button" onClick={() => setOpen(true)} className="ep-btn-primary ed-tap" style={{ fontSize: 12, padding: '9px 13px', whiteSpace: 'nowrap' }}>
            {staff ? '＋ Nouveau concours' : 'Lancer un concours'}
          </button>
        </div>
      </div>
      <div className="ed-body" style={{ flexDirection: 'column', gap: 16 }}>
        {staff && (
          <AdminTable<AdminContestDto>
            path="/admin/contests"
            title="Concours"
            countLabel={(n) => (n === 1 ? '1 concours' : `${n} concours`)}
            columns={COLUMNS}
            filters={FILTERS}
            searchPlaceholder="Rechercher un concours"
            empty="Aucun concours"
            rowHref={(c) => `${base}/${c.id}`}
            canExport
          />
        )}
        {!staff && feed.state === 'loading' && <div role="status" aria-label="Chargement des concours" className="ep-skeleton-delayed ed-row" style={{ minHeight: 56 }} />}
        {!staff && feed.state === 'error' && (
          <div role="alert" style={{ padding: '30px 16px', textAlign: 'center' }}>
            <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: '0 0 12px' }}>Impossible de charger les concours.</p>
            <button type="button" onClick={feed.retry} className="ep-btn-primary">Réessayer</button>
          </div>
        )}
        {!staff && feed.state === 'ready' && items.length === 0 && (
          <p style={{ padding: '30px 16px', textAlign: 'center', fontSize: 13, color: 'var(--muted)', margin: 0 }}>Vous n&apos;avez pas encore lancé de concours.</p>
        )}
        {!staff && items.length > 0 && (
          <ul className="ep-card ed-main" style={{ listStyle: 'none', margin: 0, padding: 0, overflow: 'hidden', gap: 0 }}>
            {items.map((c) => (
              <li key={c.id} className="ed-row" style={{ gap: 12, justifyContent: 'space-between' }}>
                <span style={{ fontSize: 14, minWidth: 0 }}>
                  <Link href={`${base}/${c.id}`} style={{ fontWeight: 700, color: 'inherit' }}>{c.title}</Link>{' '}
                  <span style={{ color: 'var(--muted2)', fontSize: 12 }}>
                    <Parts items={[`Date limite ${date(c.deadline)}`, `${c.entryCount} participations`]} />
                  </span>
                </span>
                <span style={{ fontSize: 11, fontWeight: 700, padding: '3px 8px', border: '1px solid var(--ink)', borderRadius: 4, whiteSpace: 'nowrap' }}>{STATE_LABEL[c.state]}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {open && <ContestFormModal staff={staff} onClose={() => setOpen(false)} onSaved={(c) => { setOpen(false); router.push(`${base}/${c.id}`); }} />}
    </div>
  );
}
