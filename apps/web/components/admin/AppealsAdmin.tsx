'use client';

// AD-13: « Appels » section of the admin console: the queue of appeals against sanctions, as an AD-1 table (sorts,
// filters, CSV export; default order pending first). The person opens an appeal to see it and decide. A pending appeal shows
// the sanction, the person's message and the three possible decisions (Maintenir, Réduire, Lever) with a required
// response note that is sent to the person. A decision is final (no re-appeal); the API is the authority.
import { useRef, useState } from 'react';
import {
  APPEAL_STATUSES,
  APPEAL_STATUS_LABEL,
  APPEAL_NOTE_MAX,
  SANCTION_LEVELS,
  SANCTION_LEVEL_LABEL,
  SUSPENSION_DURATIONS,
  SUSPENSION_DURATION_LABEL,
  type AdminAppealItem,
  type AppealDecision,
} from '@encre-et-plume/shared';
import { decideAppeal } from '../../lib/api';
import { fmtDateTime, levelWithDuration } from '../../lib/sanctions';
import { useModalDialog } from '../../lib/useModalDialog';
import OnBrandSelect from '../form/OnBrandSelect';
import Spinner from '../Spinner';
import AdminTable, { type AdminColumn, type AdminFilter } from './table/AdminTable';
import Toast from '../Toast';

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

const clip = (t: string) => (t.length > 80 ? `${t.slice(0, 80)}…` : t);
const FILTERS: AdminFilter[] = [
  { key: 'status', label: 'Statut', kind: 'multi', options: APPEAL_STATUSES.map((v) => ({ value: v, label: APPEAL_STATUS_LABEL[v] })) },
  { key: 'level', label: 'Sanction', kind: 'multi', options: SANCTION_LEVELS.map((v) => ({ value: v, label: SANCTION_LEVEL_LABEL[v] })) },
  { key: 'created', label: 'Dépôt', kind: 'daterange' },
];

/** The appeal and its decision form (the card above) in a focus-trapped dialog. */
function AppealDialog({ a, onClose, onDone }: { a: AdminAppealItem; onClose: () => void; onDone: (message: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useModalDialog(ref, onClose, false);
  return (
    <>
      <div aria-hidden="true" onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(22, 19, 15, 0.65)', zIndex: 60 }} />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={`Appel de ${a.userName ?? 'Compte supprimé'}`}
        style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 61, width: 'min(620px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 32px)', overflowY: 'auto', background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 4, padding: 12 }}
      >
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          <AppealCard a={a} onDone={onDone} />
        </ul>
        <div style={{ textAlign: 'right' }}>
          <button type="button" className="ep-btn-secondary" onClick={onClose} style={{ minHeight: 44, padding: '0 16px' }}>
            Fermer
          </button>
        </div>
      </div>
    </>
  );
}

export default function AppealsAdmin() {
  const [open, setOpen] = useState<AdminAppealItem | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [toast, setToast] = useState<string | null>(null);

  const columns: AdminColumn<AdminAppealItem>[] = [
    {
      key: 'userName',
      label: 'Personne',
      sortable: true,
      render: (a) => (
        <button type="button" className="adm-sort" aria-label={`Ouvrir l'appel de ${a.userName ?? 'Compte supprimé'}`} onClick={() => setOpen(a)} style={{ fontWeight: 700, textAlign: 'left' }}>
          {a.userName ?? 'Compte supprimé'}
        </button>
      ),
    },
    { key: 'level', label: 'Sanction', sortable: true, render: (a) => levelWithDuration(a.sanction.level, a.sanction.startsAt, a.sanction.endsAt) },
    { key: 'message', label: 'Message', render: (a) => <span style={{ overflowWrap: 'anywhere' }}>{clip(a.message)}</span> },
    { key: 'status', label: 'Statut', sortable: true, render: (a) => <b>{APPEAL_STATUS_LABEL[a.status]}</b> },
    { key: 'createdAt', label: 'Dépôt', sortable: true, render: (a) => fmtDateTime(a.createdAt) },
  ];

  return (
    <section aria-labelledby="admin-appeals-title">
      <h2 id="admin-appeals-title" className="ep-page-title" style={{ fontSize: 28, marginBottom: 14 }}>
        Appels
      </h2>
      <AdminTable<AdminAppealItem>
        path="/admin/appeals"
        title="Appels"
        countLabel={(n) => (n === 1 ? '1 appel' : `${n} appels`)}
        columns={columns}
        filters={FILTERS}
        searchPlaceholder="Rechercher un appel"
        empty="Aucun appel"
        canExport
        refreshKey={refresh}
      />
      {open && (
        <AppealDialog
          a={open}
          onClose={() => setOpen(null)}
          onDone={(m) => {
            setToast(m);
            setOpen(null);
            setRefresh((n) => n + 1);
          }}
        />
      )}
      <Toast message={toast} />
    </section>
  );
}
