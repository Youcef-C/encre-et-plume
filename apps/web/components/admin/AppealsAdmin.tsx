'use client';

// AD-13: « Appels » section of the admin console: the queue of appeals against sanctions. Each pending appeal shows
// the sanction, the person's message and the three possible decisions (Maintenir, Réduire, Lever) with a required
// response note that is sent to the person. A decision is final (no re-appeal); the API is the authority.
import { useState } from 'react';
import {
  APPEAL_STATUS_LABEL,
  APPEAL_NOTE_MAX,
  SUSPENSION_DURATIONS,
  SUSPENSION_DURATION_LABEL,
  type AdminAppealItem,
  type AppealDecision,
} from '@encre-et-plume/shared';
import { decideAppeal, getAdminAppeals } from '../../lib/api';
import { fmtDateTime, levelWithDuration } from '../../lib/sanctions';
import { useFetchState } from '../../lib/useFetchState';
import OnBrandSelect from '../form/OnBrandSelect';
import Spinner from '../Spinner';
import Toast from '../Toast';

const FILTERS = [
  { value: 'pending', label: 'En attente' },
  { value: 'all', label: 'Tous' },
] as const;
const DECISION_LABEL: Record<AppealDecision, string> = { upheld: 'Maintenir', reduced: 'Réduire', lifted: 'Lever', closed: 'Classer' };

function AppealCard({ a, onDone }: { a: AdminAppealItem; onDone: (message: string) => void }) {
  // An ended sanction can only be « Classée » (closed without change); a running one is maintained, reduced or lifted.
  const [decision, setDecision] = useState<AppealDecision>(a.sanction.active ? 'upheld' : 'closed');
  const [hours, setHours] = useState<number>(SUSPENSION_DURATIONS[0]);
  const [note, setNote] = useState('');
  const [needNote, setNeedNote] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const who = a.userName ?? 'Compte supprimé';
  const decisions = (Object.keys(DECISION_LABEL) as AppealDecision[]).filter((d) => (d === 'closed' ? !a.sanction.active : a.sanction.active && (d !== 'reduced' || a.sanction.level === 'suspension')));

  const submit = async () => {
    if (busy) return;
    if (!note.trim()) return setNeedNote(true);
    setBusy(true);
    setError(null);
    try {
      await decideAppeal(a.id, { status: decision, decisionNote: note.trim(), durationHours: decision === 'reduced' ? hours : undefined });
      onDone(`Décision enregistrée pour ${who} : ${APPEAL_STATUS_LABEL[decision]}.`);
    } catch (err) {
      setError((err as { message?: string }).message ?? "L'enregistrement a échoué.");
      setBusy(false);
    }
  };

  return (
    <li className="ep-card" style={{ padding: 17, marginBottom: 12 }}>
      <h3 style={{ margin: '0 0 4px', fontSize: 16 }}>{who}</h3>
      <p style={{ margin: '0 0 8px', fontSize: 13, color: 'var(--muted)' }}>
        <b style={{ color: 'var(--ink)' }}>{levelWithDuration(a.sanction.level, a.sanction.startsAt, a.sanction.endsAt)}</b> depuis le {fmtDateTime(a.sanction.startsAt)}
        {a.sanction.endsAt ? `, jusqu'au ${fmtDateTime(a.sanction.endsAt)}` : ''}
      </p>
      <p style={{ margin: '0 0 6px', fontSize: 13, overflowWrap: 'anywhere' }}>
        <b>Motif de la sanction :</b> {a.sanction.reason}
      </p>
      <p style={{ margin: '0 0 10px', fontSize: 14, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        <b>Message de la personne ({fmtDateTime(a.createdAt)}) :</b> {a.message}
      </p>
      {a.status !== 'pending' ? (
        <p style={{ margin: 0, fontSize: 13, overflowWrap: 'anywhere' }}>
          <b>{APPEAL_STATUS_LABEL[a.status]}</b>
          {a.decidedByName ? ` par ${a.decidedByName}` : ''}
          {a.decidedAt ? `, le ${fmtDateTime(a.decidedAt)}` : ''}. {a.decisionNote}
        </p>
      ) : (
        <div>
          <label htmlFor={`decision-${a.id}`} style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
            Décision pour {who}
          </label>
          <OnBrandSelect id={`decision-${a.id}`} value={decision} onChange={(e) => setDecision(e.target.value as AppealDecision)} style={{ minHeight: 44, minWidth: 180 }}>
            {decisions.map((d) => (
              <option key={d} value={d}>
                {DECISION_LABEL[d]}
              </option>
            ))}
          </OnBrandSelect>
          {decision === 'reduced' && (
            <div style={{ marginTop: 10 }}>
              <label htmlFor={`hours-${a.id}`} style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
                Nouvelle durée totale de la suspension
              </label>
              <OnBrandSelect id={`hours-${a.id}`} value={String(hours)} onChange={(e) => setHours(Number(e.target.value))} style={{ minHeight: 44, minWidth: 120 }}>
                {SUSPENSION_DURATIONS.map((h) => (
                  <option key={h} value={String(h)}>
                    {SUSPENSION_DURATION_LABEL[h]}
                  </option>
                ))}
              </OnBrandSelect>
            </div>
          )}
          <label htmlFor={`note-${a.id}`} style={{ display: 'block', fontSize: 12, fontWeight: 700, margin: '10px 0 4px' }}>
            Réponse envoyée à la personne
          </label>
          <textarea id={`note-${a.id}`} className="ep-input" rows={3} maxLength={APPEAL_NOTE_MAX} value={note} aria-invalid={needNote} onChange={(e) => setNote(e.target.value)} style={{ width: '100%', resize: 'vertical' }} />
          {needNote && (
            <p role="alert" style={{ color: 'var(--red-text)', fontSize: 13, margin: '4px 0 0' }}>
              Écrivez la réponse envoyée à la personne.
            </p>
          )}
          {error && (
            <p role="alert" style={{ color: 'var(--red-text)', fontSize: 13, margin: '4px 0 0' }}>
              {error}
            </p>
          )}
          <p style={{ fontSize: 12, color: 'var(--muted)', margin: '8px 0' }}>La décision est définitive : la personne ne pourra pas faire appel une seconde fois.</p>
          <button type="button" className="ep-btn-primary" disabled={busy} aria-label={`Enregistrer la décision pour ${who}`} onClick={() => void submit()} style={{ minHeight: 44, padding: '0 16px' }}>
            {busy ? (
              <>
                <Spinner /> Enregistrement en cours
              </>
            ) : (
              'Enregistrer la décision'
            )}
          </button>
        </div>
      )}
    </li>
  );
}

export default function AppealsAdmin() {
  const [filter, setFilter] = useState<'pending' | 'all'>('pending');
  const [page, setPage] = useState(1);
  const [toast, setToast] = useState<string | null>(null);
  const { state, data, retry } = useFetchState(() => getAdminAppeals({ status: filter, page }), [filter, page]);
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <section aria-labelledby="admin-appeals-title">
      <h2 id="admin-appeals-title" className="ep-page-title" style={{ fontSize: 28, marginBottom: 14 }}>
        Appels
      </h2>
      <div style={{ marginBottom: 16 }}>
        <OnBrandSelect aria-label="Filtrer les appels" value={filter} onChange={(e) => { setFilter(e.target.value as 'pending' | 'all'); setPage(1); }} style={{ minHeight: 44, minWidth: 200 }}>
          {FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </OnBrandSelect>
      </div>

      {state === 'error' ? (
        <div className="ep-card" style={{ padding: 17 }}>
          <p style={{ color: 'var(--red-text)', fontWeight: 700, margin: '0 0 10px' }}>Impossible de charger les appels.</p>
          <button type="button" className="ep-btn-secondary" onClick={retry} style={{ minHeight: 44, padding: '0 16px' }}>
            Réessayer
          </button>
        </div>
      ) : state === 'loading' || !data ? (
        <div role="status" aria-busy="true" aria-label="Chargement des appels" className="ep-skeleton-delayed ep-card" style={{ height: 120 }} />
      ) : data.items.length === 0 ? (
        <div className="ep-card" style={{ padding: 17 }}>
          <p style={{ margin: 0, color: 'var(--muted)', fontWeight: 500 }}>{filter === 'pending' ? 'Aucun appel en attente.' : 'Aucun appel.'}</p>
        </div>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {data.items.map((a) => (
            <AppealCard
              key={a.id}
              a={a}
              onDone={(m) => {
                setToast(m);
                retry();
              }}
            />
          ))}
        </ul>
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
      <Toast message={toast} />
    </section>
  );
}
