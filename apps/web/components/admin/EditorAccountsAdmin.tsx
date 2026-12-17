'use client';

// AD-3: « Comptes éditeurs » section of the admin console. The queue of editor accounts asking to be
// verified (PE-1 requests) as an AD-1 management table. « Vérifier » confirms then sets the verified flag, « Rejeter » needs a reason
// (one by one from the row menu, or in bulk);
// the API is the authority (a stale second click answers 409 and the row refreshes). Task 26: « Ajouter un compte »
// makes an existing member a verified publisher directly. Task 35: a publisher's house name change waits here
// (« Changement de nom en attente »), validated or refused (with a reason) from the row menu.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  EDITOR_DECISION_REASON_MAX,
  EDITOR_VERIFICATION_STATUSES,
  EDITOR_VERIFICATION_STATUS_LABEL,
  type AdminEditorAccountItem,
  type EditorDecision,
  type EditorVerificationStatus,
  type HouseNameDecision,
} from '@encre-et-plume/shared';
import { adminBulk, decideEditorAccount, decideHouseName, getAdminEditorAccountCounts } from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';
import { useSession } from '../../lib/session';
import { canViewAs, viewAs } from '../../lib/viewAs';
import { useModalDialog } from '../../lib/useModalDialog';
import { CheckIcon } from '../icons';
import { MenuItem } from '../OverflowMenu';
import AdminTable, { type AdminColumn, type AdminFilter } from './table/AdminTable';
import BulkDialog from './table/BulkDialog';
import Toast from '../Toast';
import { EDITOR_ACCOUNTS_CHANGED } from './editorAccountsEvents';
import AddEditorAccountDialog from './AddEditorAccountDialog';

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

const PATH = '/admin/editor-accounts';
const FILTERS: AdminFilter[] = [
  { key: 'status', label: 'Statut', kind: 'multi', options: EDITOR_VERIFICATION_STATUSES.map((v) => ({ value: v, label: FILTER_LABEL[v] })) },
  { key: 'created', label: 'Demande', kind: 'daterange' },
  { key: 'nameChange', label: 'Changement de nom en attente', kind: 'yesno' }, // Task 35
];
const QUEUE_HREF = `/admin/comptes-editeurs?status=pending&sort=createdAt&dir=asc`;
const NAMES_HREF = '/admin/comptes-editeurs?nameChange=yes';

// The two decision dialogs share their chrome.
const BACKDROP = { position: 'fixed', inset: 0, background: 'rgba(22, 19, 15, 0.65)', zIndex: 60 } as const;
const PANEL = {
  position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 61,
  width: 'min(480px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 32px)', display: 'flex', flexDirection: 'column',
  background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 4,
} as const;
const DIALOG_TITLE = { fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 14, letterSpacing: '.1em', textTransform: 'uppercase', padding: '16px 18px 10px', margin: 0 } as const;
const FOOTER = { display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '10px 18px 16px', borderTop: '1px solid var(--line)' } as const;
const BANNER = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, padding: '12px 16px', marginBottom: 16, border: '1px dashed var(--ink)', borderRadius: 4 } as const;

export default function EditorAccountsAdmin() {
  const [deciding, setDeciding] = useState<{ item: AdminEditorAccountItem; decision: EditorDecision } | null>(null);
  const [naming, setNaming] = useState<AdminEditorAccountItem | null>(null);
  const [bulk, setBulk] = useState<{ decision: EditorDecision; rows: AdminEditorAccountItem[]; done: () => void } | null>(null);
  const [adding, setAdding] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  const sp = useSearchParams();
  const onPending = sp.get('status') === 'pending';
  const onNames = sp.get('nameChange') === 'yes';
  const account = useSession().account;

  const counts = useFetchState(() => getAdminEditorAccountCounts(), []);
  const pending = counts.data?.pending ?? 0;
  const pendingNames = counts.data?.pendingNames ?? 0;

  const say = (message: string) => {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  };
  const changed = () => {
    setRefresh((n) => n + 1);
    counts.retry();
    window.dispatchEvent(new Event(EDITOR_ACCOUNTS_CHANGED));
  };

  const columns: AdminColumn<AdminEditorAccountItem>[] = [
    {
      key: 'houseName',
      label: 'Maison',
      sortable: true,
      render: (r) => (
        <div style={{ overflowWrap: 'anywhere', lineHeight: 1.4 }}>
          {/* F-14: an erased editor's request keeps the decision, not the house name. */}
          <b>{r.houseName || 'Maison effacée'}</b>
          {r.website && (
            <div>
              <a href={r.website} target="_blank" rel="noopener noreferrer">
                {r.website}
              </a>
            </div>
          )}
          {r.message && <div style={{ color: 'var(--muted)', whiteSpace: 'pre-wrap' }}>{r.message}</div>}
          {r.pendingHouseName && <div style={{ fontWeight: 700 }}>{`Nouveau nom demandé : ${r.pendingHouseName}`}</div>}
        </div>
      ),
    },
    {
      key: 'accountName',
      label: 'Personne',
      sortable: true,
      render: (r) => (
        <div style={{ overflowWrap: 'anywhere', lineHeight: 1.4 }}>
          {r.accountName}
          <div style={{ color: 'var(--muted)' }}>{r.accountEmail}</div>
        </div>
      ),
    },
    { key: 'status', label: 'Statut', sortable: true, render: (r) => <StatusLabel status={r.status} /> },
    { key: 'createdAt', label: 'Demande', sortable: true, render: (r) => fmt(r.createdAt) },
    {
      key: 'decidedAt',
      label: 'Décision',
      sortable: true,
      render: (r) =>
        r.status === 'pending' ? (
          'En attente'
        ) : (
          <span style={{ overflowWrap: 'anywhere' }}>
            {r.decidedAt ? `${fmt(r.decidedAt)}, par ${r.decidedByName ?? 'un compte supprimé'}` : null}
            {r.decisionNote ? ` : ${r.decisionNote}` : null}
          </span>
        ),
    },
  ];

  return (
    <section aria-labelledby="admin-editors-title">
      <h2 id="admin-editors-title" className="ep-page-title" style={{ fontSize: 28, marginBottom: 14 }}>
        Comptes éditeurs
      </h2>

      {pending > 0 && (
        <div role="status" style={BANNER}>
          <span style={{ fontWeight: 700 }}>
            {pending} {pending > 1 ? 'comptes éditeurs en attente' : 'compte éditeur en attente'} de vérification
          </span>
          {!onPending && (
            <Link href={QUEUE_HREF} className="ep-btn-dark" style={{ minHeight: 44, padding: '0 16px', display: 'inline-flex', alignItems: 'center' }}>
              Vérifier
            </Link>
          )}
        </div>
      )}
      {pendingNames > 0 && (
        <div role="status" style={BANNER}>
          <span style={{ fontWeight: 700 }}>
            {pendingNames} {pendingNames > 1 ? 'changements de nom en attente' : 'changement de nom en attente'}
          </span>
          {!onNames && (
            <Link href={NAMES_HREF} className="ep-btn-dark" style={{ minHeight: 44, padding: '0 16px', display: 'inline-flex', alignItems: 'center' }}>
              Examiner
            </Link>
          )}
        </div>
      )}

      <AdminTable<AdminEditorAccountItem>
        path={PATH}
        title="Demandes de vérification"
        countLabel={(n) => (n === 1 ? '1 demande' : `${n} demandes`)}
        columns={columns}
        filters={FILTERS}
        searchPlaceholder="Rechercher une maison ou une personne"
        rowActions={(r, close) => {
          // Task 25: a request is an editor account's (the API still refuses an admin one).
          const target = { id: r.accountId, role: 'editor' as const };
          return (
            <>
              {canViewAs(account, target) && (
                <MenuItem ariaLabel={`Voir en tant que ${r.accountName}`} onClick={() => { close(); void viewAs(target, say); }}>
                  Voir en tant que
                </MenuItem>
              )}
              {r.status === 'pending' ? (
                <>
                  <MenuItem ariaLabel={`Vérifier, ${r.accountName}, ${r.houseName}`} onClick={() => { close(); setDeciding({ item: r, decision: 'verify' }); }}>
                    Vérifier
                  </MenuItem>
                  <MenuItem ariaLabel={`Rejeter, ${r.accountName}, ${r.houseName}`} onClick={() => { close(); setDeciding({ item: r, decision: 'reject' }); }}>
                    Rejeter
                  </MenuItem>
                </>
              ) : r.pendingHouseName ? (
                <MenuItem ariaLabel={`Changement de nom, ${r.accountName}, ${r.houseName}`} onClick={() => { close(); setNaming(r); }}>
                  Changement de nom
                </MenuItem>
              ) : (
                <p style={{ margin: 0, padding: '8px 13px', fontSize: 13, color: 'var(--muted)' }}>Demande déjà traitée</p>
              )}
            </>
          );
        }}
        bulkActions={[
          { label: 'Vérifier', intent: 'success', onRun: (rows, done) => setBulk({ decision: 'verify', rows, done }) },
          { label: 'Refuser', intent: 'danger', onRun: (rows, done) => setBulk({ decision: 'reject', rows, done }) },
        ]}
        empty="Aucune demande dans cette liste"
        canExport
        refreshKey={refresh}
        toolbar={
          <button type="button" className="ep-btn-compact ep-btn-compact--primary" onClick={() => setAdding(true)}>
            Ajouter un compte
          </button>
        }
      />

      {adding && (
        <AddEditorAccountDialog
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false);
            changed();
            say('Compte éditeur ajouté.');
          }}
        />
      )}

      {bulk && (
        <BulkDialog
          title={bulk.decision === 'verify' ? 'Vérifier les comptes' : 'Refuser les demandes'}
          confirmLabel={bulk.decision === 'verify' ? 'Confirmer la vérification' : 'Refuser les demandes'}
          intent={bulk.decision === 'verify' ? 'success' : 'danger'}
          reason={bulk.decision === 'reject' ? { label: 'Motif du refus, transmis aux personnes', max: EDITOR_DECISION_REASON_MAX } : undefined}
          run={(reason) => adminBulk(PATH, { decision: bulk.decision, reason: reason || undefined, ids: bulk.rows.map((r) => r.id) })}
          labelOf={(id) => bulk.rows.find((r) => r.id === id)?.houseName ?? id}
          onClose={(done) => {
            if (done) {
              bulk.done();
              changed();
              say(bulk.decision === 'verify' ? 'Comptes vérifiés.' : 'Demandes refusées.');
            }
            setBulk(null);
          }}
        >
          <p style={{ margin: 0 }}>
            {bulk.decision === 'verify'
              ? `Confirmer la vérification de ${bulk.rows.length} compte${bulk.rows.length > 1 ? 's' : ''} ? Les personnes accéderont à l'espace éditeur et seront prévenues.`
              : `Refuser ${bulk.rows.length} demande${bulk.rows.length > 1 ? 's' : ''} de vérification ? Le motif est transmis aux personnes.`}
          </p>
        </BulkDialog>
      )}

      {deciding && <DecisionDialog {...deciding} onClose={() => setDeciding(null)} onChanged={changed} say={say} />}
      {naming && <HouseNameDialog item={naming} onClose={() => setNaming(null)} onChanged={changed} say={say} />}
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
      <div aria-hidden="true" onClick={() => !busy && onClose()} style={BACKDROP} />
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="editor-decision-title" aria-busy={busy} style={PANEL}>
        <h3 id="editor-decision-title" style={DIALOG_TITLE}>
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
        <div style={FOOTER}>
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

/** Task 35: the old and the requested name; « Valider » or « Refuser » (a reason is required, sent to the publisher). */
function HouseNameDialog({
  item,
  onClose,
  onChanged,
  say,
}: {
  item: AdminEditorAccountItem;
  onClose: () => void;
  onChanged: () => void;
  say: (m: string) => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [reason, setReason] = useState('');
  const [needReason, setNeedReason] = useState(false);
  const [busy, setBusy] = useState(false);
  useModalDialog(dialogRef, onClose, busy);
  const name = item.pendingHouseName!;

  const decide = async (decision: HouseNameDecision) => {
    if (busy) return;
    if (decision === 'refuse' && !reason.trim()) return setNeedReason(true);
    setNeedReason(false);
    setBusy(true);
    try {
      await decideHouseName(item.accountId, decision === 'approve' ? { decision, name } : { decision, name, reason: reason.trim() });
      say(decision === 'approve' ? 'Nouveau nom validé.' : 'Nouveau nom refusé.');
      onClose();
    } catch (err) {
      // A 409: the publisher cancelled or replaced the request, or another admin decided; the list shows it as it is now.
      say((err as { message?: string }).message ?? "L'action a échoué.");
      onClose();
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  return (
    <>
      <div aria-hidden="true" onClick={() => !busy && onClose()} style={BACKDROP} />
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="house-name-title" aria-busy={busy} style={PANEL}>
        <h3 id="house-name-title" style={DIALOG_TITLE}>
          Changement de nom
        </h3>
        <div style={{ overflowY: 'auto', padding: '0 18px 10px', fontSize: 14, lineHeight: 1.5 }}>
          <dl style={{ margin: '0 0 12px', display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 12px', overflowWrap: 'anywhere' }}>
            <dt style={{ color: 'var(--muted)' }}>Nom actuel</dt>
            <dd style={{ margin: 0 }}>{item.houseName}</dd>
            <dt style={{ color: 'var(--muted)' }}>Nom demandé</dt>
            <dd style={{ margin: 0, fontWeight: 700 }}>{name}</dd>
          </dl>
          <label htmlFor="house-refuse-reason" style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
            Motif du refus
          </label>
          <textarea
            id="house-refuse-reason"
            className="ep-input"
            rows={3}
            maxLength={EDITOR_DECISION_REASON_MAX}
            value={reason}
            aria-invalid={needReason}
            aria-describedby={needReason ? 'house-refuse-err' : 'house-refuse-help'}
            onChange={(e) => setReason(e.target.value)}
            style={{ width: '100%', resize: 'vertical' }}
          />
          {needReason ? (
            <p id="house-refuse-err" role="alert" style={{ color: 'var(--red-text)', fontSize: 13, margin: '4px 0 0' }}>
              Indiquez le motif du refus.
            </p>
          ) : (
            <p id="house-refuse-help" style={{ color: 'var(--muted)', fontSize: 13, margin: '4px 0 0' }}>
              Requis pour refuser, transmis à la personne.
            </p>
          )}
        </div>
        <div style={FOOTER}>
          {busy && (
            <span role="status" style={{ marginRight: 'auto', fontSize: 13, color: 'var(--muted)' }}>
              Enregistrement en cours
            </span>
          )}
          <button type="button" className="ep-btn-secondary" disabled={busy} onClick={onClose} style={{ minHeight: 44, padding: '0 16px' }}>
            Annuler
          </button>
          <button type="button" className="ep-btn-danger" aria-disabled={busy} onClick={() => void decide('refuse')} style={{ minHeight: 44, padding: '0 16px' }}>
            Refuser
          </button>
          <button type="button" className="ep-btn-success" aria-disabled={busy} onClick={() => void decide('approve')} style={{ minHeight: 44, padding: '0 16px' }}>
            Valider
          </button>
        </div>
      </div>
    </>
  );
}
