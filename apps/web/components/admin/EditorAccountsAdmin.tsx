'use client';

// AD-3: « Comptes éditeurs » section of the admin console. The queue of editor accounts asking to be
// verified (PE-1 requests). « Vérifier » confirms then sets the verified flag, « Rejeter » needs a reason;
// the API is the authority (a stale second click answers 409 and the row refreshes).
import { useEffect, useRef, useState } from 'react';
import {
  EDITOR_DECISION_REASON_MAX,
  EDITOR_VERIFICATION_STATUSES,
  EDITOR_VERIFICATION_STATUS_LABEL,
  type AdminEditorAccountItem,
  type EditorDecision,
  type EditorVerificationStatus,
} from '@encre-et-plume/shared';
import { decideEditorAccount, getAdminEditorAccountCounts, getAdminEditorAccounts } from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';
import { useModalDialog } from '../../lib/useModalDialog';
import { CheckIcon } from '../icons';
import OnBrandSelect from '../form/OnBrandSelect';
import Parts from '../Parts';
import Toast from '../Toast';
import { EDITOR_ACCOUNTS_CHANGED } from './editorAccountsEvents';

const TOAST_MS = 4000;
const FILTER_LABEL: Record<EditorVerificationStatus, string> = { pending: 'En attente', approved: 'Vérifiés', rejected: 'Rejetés' };
const fmt = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });

/** Text always carries the state (the icon is decoration). */
function StatusLabel({ status }: { status: EditorVerificationStatus }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: status === 'pending' ? 700 : 500 }}>
      {status === 'approved' && <CheckIcon size={14} />}
      {status === 'approved' ? 'Compte vérifié' : EDITOR_VERIFICATION_STATUS_LABEL[status]}
    </span>
  );
}

export default function EditorAccountsAdmin() {
  const [filter, setFilter] = useState<EditorVerificationStatus>('pending');
  const [page, setPage] = useState(1);
  const [deciding, setDeciding] = useState<{ item: AdminEditorAccountItem; decision: EditorDecision } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const { state, data, retry } = useFetchState(() => getAdminEditorAccounts({ status: filter, page }), [filter, page]);
  const counts = useFetchState(() => getAdminEditorAccountCounts(), []);
  const pending = counts.data?.pending ?? 0;

  const say = (message: string) => {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  };
  const changed = () => {
    retry();
    counts.retry();
    window.dispatchEvent(new Event(EDITOR_ACCOUNTS_CHANGED));
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  // A decision may have emptied the last page: step back instead of stranding on an empty page.
  useEffect(() => {
    if (data && page > 1 && data.items.length === 0) setPage(totalPages);
  }, [data, page, totalPages]);

  return (
    <section aria-labelledby="admin-editors-title">
      <h2 id="admin-editors-title" className="ep-page-title" style={{ fontSize: 28, marginBottom: 14 }}>
        Comptes éditeurs
      </h2>

      {pending > 0 && (
        <div
          role="status"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, padding: '12px 16px', marginBottom: 16, border: '1px dashed var(--ink)', borderRadius: 4 }}
        >
          <span style={{ fontWeight: 700 }}>
            {pending} {pending > 1 ? 'comptes éditeurs en attente' : 'compte éditeur en attente'} de vérification
          </span>
          {filter !== 'pending' && (
            <button type="button" className="ep-btn-dark" onClick={() => { setFilter('pending'); setPage(1); }} style={{ minHeight: 44, padding: '0 16px' }}>
              Vérifier
            </button>
          )}
        </div>
      )}

      <div style={{ marginBottom: 16 }}>
        <OnBrandSelect
          aria-label="Filtrer par statut"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value as EditorVerificationStatus);
            setPage(1);
          }}
          style={{ minHeight: 44, minWidth: 200 }}
        >
          {EDITOR_VERIFICATION_STATUSES.map((s) => (
            <option key={s} value={s}>
              {FILTER_LABEL[s]}
            </option>
          ))}
        </OnBrandSelect>
      </div>

      {state === 'error' ? (
        <div className="ep-card" style={{ padding: 17 }}>
          <p style={{ color: 'var(--red-text)', fontWeight: 700, margin: '0 0 10px' }}>Impossible de charger les comptes éditeurs.</p>
          <button type="button" className="ep-btn-secondary" onClick={retry} style={{ minHeight: 44, padding: '0 16px' }}>
            Réessayer
          </button>
        </div>
      ) : state === 'loading' || !data ? (
        <div role="status" aria-busy="true" aria-label="Chargement des comptes éditeurs" className="ep-skeleton-delayed ep-card" style={{ overflow: 'hidden' }}>
          {[1, 2, 3].map((i) => (
            <div key={i} aria-hidden="true" style={{ height: 96, borderBottom: '1px solid var(--line)', background: 'var(--surface2)', opacity: 0.5 + i * 0.1 }} />
          ))}
        </div>
      ) : data.items.length === 0 ? (
        <div className="ep-card" style={{ padding: 17 }}>
          <p style={{ margin: 0, color: 'var(--muted)', fontWeight: 500 }}>{filter === 'pending' ? 'Aucun compte en attente' : 'Aucun compte dans cette liste'}</p>
        </div>
      ) : (
        <ul className="ep-card" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {data.items.map((r) => (
            <li key={r.id} style={{ display: 'flex', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between', padding: '14px 16px', borderBottom: '1px solid var(--line)' }}>
              <div style={{ minWidth: 0, flex: '1 1 320px', overflowWrap: 'anywhere', fontSize: 14, lineHeight: 1.5 }}>
                <div style={{ fontWeight: 700 }}>
                  {/* F-14: an erased editor's request keeps the decision, not the house name. */}
                  <Parts items={[r.houseName || 'Maison effacée', r.accountName]} />
                </div>
                <div style={{ color: 'var(--muted)', fontSize: 13 }}>
                  <Parts items={[r.accountEmail, `demande du ${fmt(r.createdAt)}`]} />
                </div>
                {r.website && (
                  <a href={r.website} target="_blank" rel="noopener noreferrer" style={{ fontSize: 13 }}>
                    {r.website}
                  </a>
                )}
                {r.message && <p style={{ margin: '6px 0 0', whiteSpace: 'pre-wrap' }}>{r.message}</p>}
                {r.status !== 'pending' && (
                  <div style={{ color: 'var(--muted)', fontSize: 13, marginTop: 6 }}>
                    {r.decidedAt ? `${fmt(r.decidedAt)}, par ${r.decidedByName ?? 'un compte supprimé'}` : null}
                    {r.decisionNote ? ` : ${r.decisionNote}` : null}
                  </div>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                <StatusLabel status={r.status} />
                {r.status === 'pending' && (
                  <>
                    <button
                      type="button"
                      className="ep-btn-success"
                      aria-label={`Vérifier, ${r.accountName}, ${r.houseName}`}
                      onClick={() => setDeciding({ item: r, decision: 'verify' })}
                      style={{ minHeight: 44, padding: '0 16px' }}
                    >
                      Vérifier
                    </button>
                    <button
                      type="button"
                      className="ep-btn-secondary"
                      aria-label={`Rejeter, ${r.accountName}, ${r.houseName}`}
                      onClick={() => setDeciding({ item: r, decision: 'reject' })}
                      style={{ minHeight: 44, padding: '0 16px' }}
                    >
                      Rejeter
                    </button>
                  </>
                )}
              </div>
            </li>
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

      {deciding && <DecisionDialog {...deciding} onClose={() => setDeciding(null)} onChanged={changed} say={say} />}
      <Toast message={toast} />
    </section>
  );
}

function DecisionDialog({
  item,
  decision,
  onClose,
  onChanged,
  say,
}: {
  item: AdminEditorAccountItem;
  decision: EditorDecision;
  onClose: () => void;
  onChanged: () => void;
  say: (m: string) => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [reason, setReason] = useState('');
  const [needReason, setNeedReason] = useState(false);
  const [busy, setBusy] = useState(false);
  useModalDialog(dialogRef, onClose, busy);
  const verify = decision === 'verify';

  const submit = async () => {
    if (busy) return;
    if (!verify && !reason.trim()) return setNeedReason(true);
    setNeedReason(false);
    setBusy(true);
    try {
      await decideEditorAccount(item.id, { decision, reason: verify ? undefined : reason.trim() });
      say(verify ? 'Compte vérifié.' : 'Demande rejetée.');
      onClose();
    } catch (err) {
      // A failure (or a 409: already decided elsewhere) leaves the row as the server has it.
      say((err as { message?: string }).message ?? "L'action a échoué.");
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  return (
    <>
      <div aria-hidden="true" onClick={() => !busy && onClose()} style={{ position: 'fixed', inset: 0, background: 'rgba(22, 19, 15, 0.65)', zIndex: 60 }} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="editor-decision-title"
        aria-busy={busy}
        style={{
          position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 61,
          width: 'min(480px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 32px)', display: 'flex', flexDirection: 'column',
          background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 4,
        }}
      >
        <h3 id="editor-decision-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 14, letterSpacing: '.1em', textTransform: 'uppercase', padding: '16px 18px 10px', margin: 0 }}>
          {verify ? 'Vérifier ce compte' : 'Rejeter cette demande'}
        </h3>
        <div style={{ overflowY: 'auto', padding: '0 18px 10px', fontSize: 14, lineHeight: 1.5 }}>
          {verify ? (
            <p style={{ margin: 0 }}>
              Confirmer la vérification de {item.accountName} ({item.houseName}) ? Le compte accédera à l&apos;espace éditeur et la personne sera prévenue.
            </p>
          ) : (
            <>
              <p style={{ margin: '0 0 10px' }}>
                Rejeter la demande de {item.accountName} ({item.houseName}). Le motif est transmis à la personne.
              </p>
              <label htmlFor="editor-reject-reason" style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
                Motif du rejet
              </label>
              <textarea
                id="editor-reject-reason"
                className="ep-input"
                rows={3}
                maxLength={EDITOR_DECISION_REASON_MAX}
                value={reason}
                aria-invalid={needReason}
                aria-describedby={needReason ? 'editor-reject-err' : undefined}
                onChange={(e) => setReason(e.target.value)}
                style={{ width: '100%', resize: 'vertical' }}
              />
              {needReason && (
                <p id="editor-reject-err" role="alert" style={{ color: 'var(--red-text)', fontSize: 13, margin: '4px 0 0' }}>
                  Indiquez le motif du rejet.
                </p>
              )}
            </>
          )}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '10px 18px 16px', borderTop: '1px solid var(--line)' }}>
          {busy && (
            <span role="status" style={{ marginRight: 'auto', fontSize: 13, color: 'var(--muted)' }}>
              Enregistrement en cours
            </span>
          )}
          <button type="button" className="ep-btn-secondary" disabled={busy} onClick={onClose} style={{ minHeight: 44, padding: '0 16px' }}>
            Annuler
          </button>
          <button type="button" className={verify ? 'ep-btn-success' : 'ep-btn-danger'} aria-disabled={busy} onClick={() => void submit()} style={{ minHeight: 44, padding: '0 16px' }}>
            {verify ? 'Confirmer la vérification' : 'Rejeter la demande'}
          </button>
        </div>
      </div>
    </>
  );
}
