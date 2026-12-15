'use client';

// PE-6 — « Concours » (/espace-editeur/concours): the editor's own contests and the « Lancer un concours »
// modal. Inferred story, nothing drawn: the Espace édition head and the tendances card + hairline rows.
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { AdminContestsResponse, OrganizerContestDto, OrganizerContestsResponse } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { STATE_LABEL } from '../../lib/contestOrganizer';
import { useFetchState } from '../../lib/useFetchState';
import Parts from '../Parts';
import ContestFormModal from './ContestFormModal';
import './espace-editeur.css';

const date = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });

/** `staff`: the admin console list (every contest, owner shown, platform contests created here). */
export default function ContestsClient({ staff = false }: { staff?: boolean }) {
  // AD-9: staff filter the contests waiting for their approval (« En attente »).
  const [pendingOnly, setPendingOnly] = useState(false);
  const feed = useFetchState<OrganizerContestsResponse | AdminContestsResponse>(
    () => (staff ? api.getAdminContests(undefined, pendingOnly ? 'pending' : undefined) : api.getMyContests()),
    [staff, pendingOnly],
  );
  const base = staff ? '/admin/concours' : '/espace-editeur/concours';
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const items: (OrganizerContestDto & { owner?: string | null })[] = feed.data?.items ?? [];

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
          <div role="group" aria-label="Filtrer les concours" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {([[false, 'Tous'], [true, 'En attente']] as const).map(([v, l]) => (
              <button key={l} type="button" aria-pressed={pendingOnly === v} className={`${pendingOnly === v ? 'ep-btn-dark' : 'ep-btn-secondary'} ed-tap`} style={{ fontSize: 12, padding: '8px 12px' }} onClick={() => setPendingOnly(v)}>
                {l}
              </button>
            ))}
          </div>
        )}
        {feed.state === 'loading' && <div role="status" aria-label="Chargement des concours" className="ep-skeleton-delayed ed-row" style={{ minHeight: 56 }} />}
        {feed.state === 'error' && (
          <div role="alert" style={{ padding: '30px 16px', textAlign: 'center' }}>
            <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: '0 0 12px' }}>Impossible de charger les concours.</p>
            <button type="button" onClick={feed.retry} className="ep-btn-primary">Réessayer</button>
          </div>
        )}
        {feed.state === 'ready' && items.length === 0 && (
          <p style={{ padding: '30px 16px', textAlign: 'center', fontSize: 13, color: 'var(--muted)', margin: 0 }}>{staff ? (pendingOnly ? 'Aucun concours en attente.' : 'Aucun concours.') : "Vous n'avez pas encore lancé de concours."}</p>
        )}
        {items.length > 0 && (
          <ul className="ep-card ed-main" style={{ listStyle: 'none', margin: 0, padding: 0, overflow: 'hidden', gap: 0 }}>
            {items.map((c) => (
              <li key={c.id} className="ed-row" style={{ gap: 12, justifyContent: 'space-between' }}>
                <span style={{ fontSize: 14, minWidth: 0 }}>
                  <Link href={`${base}/${c.id}`} style={{ fontWeight: 700, color: 'inherit' }}>{c.title}</Link>{' '}
                  <span style={{ color: 'var(--muted2)', fontSize: 12 }}>
                    <Parts items={[...(staff ? [c.owner ?? 'Plateforme'] : []), `Date limite ${date(c.deadline)}`, `${c.entryCount} participations`]} />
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
