'use client';

// AD-2: "Signalements" section of the admin console. A status-scoped, paginated queue of reader
// reports; « Examiner » opens a focus-trapped panel with the target, the reporter's motif, the history
// and the triage actions. The API is the authority (claim/dismiss/resolve are conditional updates);
// a failed action leaves the row in its prior status and toasts.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  ADMIN_REPORT_FILTERS,
  ADMIN_REPORT_FILTER_LABEL,
  REPORT_NOTE_MAX,
  REPORT_REASONS,
  REPORT_REASON_LABEL,
  REPORT_TARGET_LABEL,
  REPORT_TARGET_TYPES,
  SUSPENSION_DURATIONS,
  SUSPENSION_DURATION_LABEL,
  type AdminReportDetail,
  type AdminReportItem,
  type ReportAction,
  type ReportBulkAction,
  type ReportStatus,
} from '@encre-et-plume/shared';
import { actOnReport, adminBulk, getAdminReport, getAdminReportPerson } from '../../lib/api';
import { useSession } from '../../lib/session';
import { useFetchState } from '../../lib/useFetchState';
import { useModalDialog } from '../../lib/useModalDialog';
import OnBrandSelect from '../form/OnBrandSelect';
import { MenuItem } from '../OverflowMenu';
import AdminTable, { type AdminColumn, type AdminFilter } from './table/AdminTable';
import BulkDialog from './table/BulkDialog';
import ConfirmDialog from '../projet/ConfirmDialog';
import Parts from '../Parts';
import Spinner from '../Spinner';
import Toast from '../Toast';
import { REPORTS_CHANGED } from './reportsEvents';

const TOAST_MS = 4000;

const STATUS_LABEL: Record<ReportStatus, string> = { queued: 'à traiter', reviewing: 'en cours', resolved: 'résolu', dismissed: 'résolu' };
const ACTION_LABEL: Record<ReportAction, string> = {
  claim: 'Prise en charge',
  dismiss: 'Rejeté',
  resolve: 'Traité',
  hide: 'Contenu masqué',
  remove: 'Contenu supprimé',
  restore: 'Contenu rétabli',
  ban: 'Compte banni',
  warn: 'Compte averti',
  suspend: 'Compte suspendu',
};

const fmt = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });

/** Dot + text (never colour-only): filled = à traiter, outlined = en cours, none = résolu. */
function StatusLabel({ status }: { status: ReportStatus }) {
  const dot = status === 'queued' ? 'var(--accent)' : status === 'reviewing' ? 'var(--ink)' : null;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: status === 'queued' ? 700 : 500 }}>
      {dot && (
        <span
          aria-hidden="true"
          style={{ width: 9, height: 9, borderRadius: '50%', background: status === 'queued' ? dot : 'transparent', border: `2px solid ${dot}` }}
        />
      )}
      {STATUS_LABEL[status]}
    </span>
  );
}

// MC-10: a message keeps no text in the report; it is named by its sender and read in its conversation (AD-11).
const targetName = (r: Pick<AdminReportItem, 'targetType' | 'targetTitle'>) =>
  r.targetType === 'message' ? 'Message privé' : `${REPORT_TARGET_LABEL[r.targetType]} ${r.targetTitle ? `« ${r.targetTitle} »` : 'indisponible'}`;
const targetDetail = (r: Pick<AdminReportItem, 'targetType' | 'targetTitle' | 'targetOwnerName'>) =>
  r.targetType === 'message' ? (r.targetOwnerName ? `de ${r.targetOwnerName}` : 'privé') : r.targetTitle ? `« ${r.targetTitle} »` : 'indisponible';

const PATH = '/admin/reports';
const FILTERS: AdminFilter[] = [
  { key: 'status', label: 'Statut', kind: 'multi', options: ADMIN_REPORT_FILTERS.map((f) => ({ value: f, label: ADMIN_REPORT_FILTER_LABEL[f].charAt(0).toUpperCase() + ADMIN_REPORT_FILTER_LABEL[f].slice(1) })) },
  { key: 'targetType', label: 'Contenu', kind: 'multi', options: REPORT_TARGET_TYPES.map((t) => ({ value: t, label: REPORT_TARGET_LABEL[t] })) },
  { key: 'reason', label: 'Motif', kind: 'multi', options: REPORT_REASONS.map((r) => ({ value: r, label: REPORT_REASON_LABEL[r] })) },
];

/** The `reporter` / `target` URL keys (from a user page) as a visible, removable notice. */
function ScopeNotice({ param, prefix }: { param: 'target' | 'reporter'; prefix: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const id = sp.get(param);
  const person = useFetchState(() => (id ? getAdminReportPerson(id) : Promise.resolve(null)), [id]);
  if (!id) return null;
  const remove = () => {
    const next = new URLSearchParams(sp.toString());
    next.delete(param);
    next.delete('page');
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };
  return (
    <div role="status" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, padding: '10px 16px', marginBottom: 12, border: '1px dashed var(--ink)', borderRadius: 4 }}>
      <b>{`${prefix} ${person.data?.displayName ?? (person.state === 'error' ? 'un compte introuvable' : '…')}`}</b>
      <button type="button" className="ep-btn-compact ep-btn-compact--secondary" onClick={remove}>
        Retirer ce filtre
      </button>
    </div>
  );
}

export default function ReportsAdmin() {
  const [openId, setOpenId] = useState<string | null>(null);
  const [bulk, setBulk] = useState<{ action: ReportBulkAction; rows: AdminReportItem[]; done: () => void } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const say = (message: string) => {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  };
  const changed = () => {
    setRefresh((n) => n + 1);
    window.dispatchEvent(new Event(REPORTS_CHANGED));
  };

  const columns: AdminColumn<AdminReportItem>[] = [
    { key: 'createdAt', label: 'Date', sortable: true, render: (r) => fmt(r.createdAt) },
    {
      key: 'targetType',
      label: 'Contenu',
      sortable: true,
      render: (r) => (
        <button
          type="button"
          className="adm-sort"
          aria-label={`Examiner, ${targetName(r)}, ${REPORT_REASON_LABEL[r.reason]}`}
          onClick={() => setOpenId(r.id)}
          style={{ textAlign: 'left', overflowWrap: 'anywhere' }}
        >
          <Parts items={[REPORT_TARGET_LABEL[r.targetType], targetDetail(r)]} />
        </button>
      ),
    },
    { key: 'reason', label: 'Motif', render: (r) => REPORT_REASON_LABEL[r.reason] },
    { key: 'status', label: 'Statut', sortable: true, render: (r) => <StatusLabel status={r.status} /> },
  ];

  return (
    <section aria-labelledby="admin-reports-title">
      <h2 id="admin-reports-title" className="ep-page-title" style={{ fontSize: 28, marginBottom: 14 }}>
        Signalements
      </h2>

      <ScopeNotice param="target" prefix="Signalements reçus par" />
      <ScopeNotice param="reporter" prefix="Signalements faits par" />

      <AdminTable<AdminReportItem>
        path={PATH}
        title="Signalements"
        countLabel={(n) => (n === 1 ? '1 signalement' : `${n} signalements`)}
        columns={columns}
        filters={FILTERS}
        searchPlaceholder="Rechercher un contenu ou une personne"
        rowActions={(r, close) => (
          <MenuItem ariaLabel={`Examiner, ${targetName(r)}, ${REPORT_REASON_LABEL[r.reason]}`} onClick={() => { close(); setOpenId(r.id); }}>
            Examiner
          </MenuItem>
        )}
        bulkActions={[
          { label: 'Classer sans suite', intent: 'secondary', onRun: (rows, done) => setBulk({ action: 'dismiss', rows, done }) },
          { label: 'Marquer comme traité', intent: 'success', onRun: (rows, done) => setBulk({ action: 'resolve', rows, done }) },
        ]}
        empty="Aucun signalement"
        canExport
        refreshKey={refresh}
      />

      {bulk && (
        <BulkDialog
          title={bulk.action === 'dismiss' ? 'Classer sans suite' : 'Marquer comme traité'}
          confirmLabel={bulk.action === 'dismiss' ? 'Classer sans suite' : 'Marquer comme traité'}
          intent={bulk.action === 'dismiss' ? 'primary' : 'success'}
          reason={{ label: 'Note de décision (conservée dans l\'historique)', max: REPORT_NOTE_MAX }}
          run={(note) => adminBulk(PATH, { action: bulk.action, note, ids: bulk.rows.map((r) => r.id) })}
          labelOf={(id) => { const r = bulk.rows.find((x) => x.id === id); return r ? targetName(r) : id; }}
          onClose={(done) => {
            if (done) {
              bulk.done();
              changed();
              say(bulk.action === 'dismiss' ? 'Signalements classés sans suite.' : 'Signalements marqués comme traités.');
            }
            setBulk(null);
          }}
        >
          <p style={{ margin: 0 }}>
            {bulk.action === 'dismiss'
              ? `Classer sans suite ${bulk.rows.length} signalement${bulk.rows.length > 1 ? 's' : ''} ? Les personnes à l'origine des signalements sont prévenues.`
              : `Marquer ${bulk.rows.length} signalement${bulk.rows.length > 1 ? 's' : ''} comme traité${bulk.rows.length > 1 ? 's' : ''} ? Les personnes à l'origine des signalements sont prévenues.`}
          </p>
        </BulkDialog>
      )}

      {openId && <ReportPanel id={openId} onClose={() => setOpenId(null)} onChanged={changed} say={say} />}
      <Toast message={toast} />
    </section>
  );
}

function ReportPanel({ id, onClose, onChanged, say }: { id: string; onClose: () => void; onChanged: () => void; say: (m: string) => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [saved, setSaved] = useState<AdminReportDetail | null>(null);
  const [note, setNote] = useState('');
  const [needNote, setNeedNote] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmBan, setConfirmBan] = useState(false);
  const [suspending, setSuspending] = useState(false); // AD-13: « Suspendre » reveals the duration, then confirms
  const [hours, setHours] = useState<number>(SUSPENSION_DURATIONS[1]); // AD-13
  const isAdmin = useSession().account?.role === 'admin'; // the API re-checks: only an admin bans
  const { state, data, retry } = useFetchState(() => getAdminReport(id), [id]);
  const report = saved ?? data;
  useModalDialog(dialogRef, onClose, busy);

  const who = report?.targetOwnerName ?? 'la personne';
  const open = report && (report.status === 'queued' || report.status === 'reviewing');
  // AD-5: a reported comment or review can be hidden, deleted or brought back from here, whatever the report's status.
  // AD-4: a work or an illustration is revoked (« Masquer ») or restored the same way, never deleted.
  const content = report?.targetStatus ?? null;
  const published = report?.targetType === 'work' || report?.targetType === 'illustration';
  // MC-10 × AD-5: a reported message is removed (its participants then read a tombstone) or put back, never « masqué ».
  const isMessage = report?.targetType === 'message';

  const run = async (action: ReportAction) => {
    if (busy) return;
    if ((action === 'resolve' || action === 'hide' || action === 'remove' || action === 'ban' || action === 'warn' || action === 'suspend') && !note.trim()) return setNeedNote(true);
    setNeedNote(false);
    setBusy(true);
    try {
      setSaved(await actOnReport(id, { action, note: note.trim() || undefined, durationHours: action === 'suspend' ? hours : undefined }));
      setNote('');
      onChanged();
    } catch (err) {
      say((err as { message?: string }).message ?? "L'action a échoué.");
      // The report moved on under us (409): drop the stale detail and refresh panel + queue.
      setSaved(null);
      retry();
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div aria-hidden="true" onClick={() => !busy && onClose()} style={{ position: 'fixed', inset: 0, background: 'rgba(22, 19, 15, 0.65)', zIndex: 60 }} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="report-panel-title"
        aria-busy={busy || state === 'loading'}
        style={{
          position: 'fixed',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
          zIndex: 61,
          width: 'min(560px, calc(100vw - 32px))',
          maxHeight: 'calc(100vh - 32px)',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--surface)',
          border: '1px solid var(--line)',
          borderRadius: 4,
        }}
      >
        <h3 id="report-panel-title" style={{ ...heading, padding: '16px 18px 10px', margin: 0 }}>
          Examiner le signalement
        </h3>
        <div style={{ overflowY: 'auto', padding: '0 18px 10px', fontSize: 14, lineHeight: 1.5 }}>
          {state === 'error' && !report ? (
            <div>
              <p style={{ color: 'var(--red-text)', fontWeight: 700, margin: '0 0 10px' }}>Impossible de charger ce signalement.</p>
              <button type="button" className="ep-btn-secondary" onClick={retry} style={{ minHeight: 44, padding: '0 16px' }}>
                Réessayer
              </button>
            </div>
          ) : !report ? (
            <p role="status" style={{ color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: 8 }}>
              <Spinner /> Chargement du signalement
            </p>
          ) : (
            <>
              <dl style={{ margin: '0 0 14px', display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '6px 14px' }}>
                <dt style={dt}>Contenu</dt>
                <dd style={dd}>
                  {report.targetPath && report.targetType !== 'message' ? (
                    <Link href={report.targetPath} target="_blank" rel="noopener noreferrer">
                      {targetName(report)}
                    </Link>
                  ) : (
                    targetName(report)
                  )}
                  {report.targetOwnerName ? <span style={{ color: 'var(--muted)' }}>{`, de ${report.targetOwnerName}`}</span> : null}
                  {report.targetType === 'profile' && (
                    // AD-11: the reported person's conversations (read-only, every read logged with this report as its purpose).
                    <Link href={`/admin/messages/personne/${report.targetId}?motif=signalement&signalement=${report.id}`} style={{ display: 'flex', alignItems: 'center', minHeight: 44 }}>
                      Lire ses conversations
                    </Link>
                  )}
                  {report.targetType === 'message' && report.targetPath && (
                    // AD-11: the reported message in its conversation (read-only, the read logged with this report as its purpose).
                    <Link href={`${report.targetPath}?motif=signalement&signalement=${report.id}`} style={{ display: 'flex', alignItems: 'center', minHeight: 44 }}>
                      Lire la conversation
                    </Link>
                  )}
                </dd>
                <dt style={dt}>Motif</dt>
                <dd style={dd}>{REPORT_REASON_LABEL[report.reason]}</dd>
                {report.details && (
                  <>
                    <dt style={dt}>Détails</dt>
                    <dd style={{ ...dd, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{report.details}</dd>
                  </>
                )}
                <dt style={dt}>Signalé par</dt>
                <dd style={dd}>{report.reporterName ?? 'Compte supprimé'}</dd>
                <dt style={dt}>Statut</dt>
                <dd style={dd}>
                  <StatusLabel status={report.status} />
                </dd>
              </dl>

              <h4 style={{ ...heading, fontSize: 12, margin: '0 0 6px' }}>Historique</h4>
              <ol style={{ margin: '0 0 14px', paddingLeft: 18 }}>
                <li>
                  {fmt(report.createdAt)}, signalement reçu
                </li>
                {report.history.map((h) => (
                  <li key={h.id} style={{ overflowWrap: 'anywhere' }}>
                    {fmt(h.createdAt)}, {isMessage && h.action === 'remove' ? 'Message retiré' : isMessage && h.action === 'restore' ? 'Message rétabli' : ACTION_LABEL[h.action]} par {h.actorName ?? 'un compte supprimé'}
                    {h.note ? <span style={{ color: 'var(--muted)' }}>{` : ${h.note}`}</span> : null}
                  </li>
                ))}
              </ol>

              {open && (
                <div>
                  <label htmlFor="report-note" style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
                    Note interne
                  </label>
                  <textarea
                    id="report-note"
                    className="ep-input"
                    rows={3}
                    maxLength={REPORT_NOTE_MAX}
                    value={note}
                    aria-invalid={needNote}
                    aria-describedby={needNote ? 'report-note-err' : undefined}
                    onChange={(e) => setNote(e.target.value)}
                    style={{ width: '100%', resize: 'vertical' }}
                  />
                  {needNote && (
                    <p id="report-note-err" role="alert" style={{ color: 'var(--red-text)', fontSize: 13, margin: '4px 0 0' }}>
                      Indiquez le motif de la décision dans la note.
                    </p>
                  )}
                  {published && content === 'visible' && (
                    <p style={{ color: 'var(--muted)', fontSize: 13, margin: '4px 0 0' }}>
                      Si vous masquez ce contenu, cette note est envoyée aux personnes créditées comme motif.
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '10px 18px 16px', borderTop: '1px solid var(--line)' }}>
          {busy && (
            <span role="status" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginRight: 'auto', fontSize: 13, color: 'var(--muted)' }}>
              <Spinner /> Enregistrement en cours
            </span>
          )}
          {content && content !== 'visible' && (
            <button type="button" className="ep-btn-secondary" aria-disabled={busy} onClick={() => void run('restore')} style={{ minHeight: 44, padding: '0 16px', marginRight: 'auto' }}>
              {isMessage ? 'Rétablir le message' : 'Rétablir le contenu'}
            </button>
          )}
          {open && content === 'visible' && (
            <>
              {!isMessage && (
                <button type="button" className="ep-btn-dark" aria-disabled={busy} onClick={() => void run('hide')} style={{ minHeight: 44, padding: '0 16px' }}>
                  Masquer le contenu
                </button>
              )}
              {!published && (
                <button
                  type="button"
                  className="ep-btn-danger-outline"
                  aria-disabled={busy}
                  onClick={() => (note.trim() ? setConfirmRemove(true) : setNeedNote(true))}
                  style={{ minHeight: 44, padding: '0 16px' }}
                >
                  {isMessage ? 'Retirer le message' : 'Supprimer le contenu'}
                </button>
              )}
            </>
          )}
          {open && report.targetBanned === false && (
            <>
              {suspending && (
                // Its own row above the buttons (DOM order = reading order); the confirm button points at it.
                <p id="report-suspend-consequence" style={{ flexBasis: '100%', margin: 0, fontSize: 13, color: 'var(--muted)' }}>
                  Pendant {SUSPENSION_DURATION_LABEL[hours]}, le compte ne peut plus publier, commenter, écrire ni payer. La note est envoyée comme motif.
                </p>
              )}
              <button type="button" className="ep-btn-dark" aria-disabled={busy} aria-label={`Avertir ${who}`} onClick={() => void run('warn')} style={{ minHeight: 44, padding: '0 16px' }}>
                Avertir
              </button>
              {suspending ? (
                <>
                  <OnBrandSelect aria-label="Durée de la suspension" value={String(hours)} onChange={(e) => setHours(Number(e.target.value))} style={{ minHeight: 44, minWidth: 90 }}>
                    {SUSPENSION_DURATIONS.map((h) => (
                      <option key={h} value={String(h)}>
                        {SUSPENSION_DURATION_LABEL[h]}
                      </option>
                    ))}
                  </OnBrandSelect>
                  <button type="button" className="ep-btn-secondary" onClick={() => setSuspending(false)} style={{ minHeight: 44, padding: '0 16px' }}>
                    Annuler
                  </button>
                  <button
                    type="button"
                    className="ep-btn-danger"
                    aria-disabled={busy}
                    aria-label={`Suspendre ${who} pendant ${SUSPENSION_DURATION_LABEL[hours]}`}
                    aria-describedby="report-suspend-consequence"
                    onClick={() => {
                      setSuspending(false);
                      void run('suspend');
                    }}
                    style={{ minHeight: 44, padding: '0 16px' }}
                  >
                    Suspendre
                  </button>
                </>
              ) : (
                <button type="button" className="ep-btn-danger-outline" aria-disabled={busy} aria-label={`Suspendre ${who}`} onClick={() => (note.trim() ? setSuspending(true) : setNeedNote(true))} style={{ minHeight: 44, padding: '0 16px' }}>
                  Suspendre
                </button>
              )}
            </>
          )}
          {open && isAdmin && report.targetBanned === false && (
            <button
              type="button"
              className="ep-btn-danger-outline"
              aria-disabled={busy}
              onClick={() => (note.trim() ? setConfirmBan(true) : setNeedNote(true))}
              style={{ minHeight: 44, padding: '0 16px' }}
            >
              Bannir ce compte
            </button>
          )}
          {open && (
            <>
              {report.status === 'queued' && (
                <button type="button" className="ep-btn-dark" aria-disabled={busy} onClick={() => void run('claim')} style={{ minHeight: 44, padding: '0 16px' }}>
                  Prendre en charge
                </button>
              )}
              <button type="button" className="ep-btn-secondary" aria-disabled={busy} onClick={() => void run('dismiss')} style={{ minHeight: 44, padding: '0 16px' }}>
                Rejeter
              </button>
              <button type="button" className="ep-btn-success" aria-disabled={busy} onClick={() => void run('resolve')} style={{ minHeight: 44, padding: '0 16px' }}>
                Marquer comme traité
              </button>
            </>
          )}
          <button type="button" className="ep-btn-secondary" disabled={busy} onClick={onClose} style={{ minHeight: 44, padding: '0 16px' }}>
            Fermer
          </button>
        </div>
      </div>
      {confirmBan && (
        <ConfirmDialog
          title="Bannir ce compte ?"
          message="Le compte de la personne est banni, ses sessions s'arrêtent et ses contenus publics sont masqués. La note est envoyée comme motif à la personne. Le signalement est clos."
          confirmLabel="Bannir"
          zIndex={70}
          onCancel={() => setConfirmBan(false)}
          onConfirm={() => {
            setConfirmBan(false);
            void run('ban');
          }}
        />
      )}
      {confirmRemove && (
        <ConfirmDialog
          title={isMessage ? 'Retirer ce message ?' : 'Supprimer ce contenu ?'}
          message={
            isMessage
              ? 'Les personnes de la conversation liront « Message retiré par la modération », sans ses fichiers, et le signalement est clos. La personne qui l’a écrit reçoit la note comme motif. Le message reste conservé pour l’équipe et peut être rétabli depuis ce panneau.'
              : 'Le contenu disparaît du site et le signalement est clos. Il reste conservé et peut être rétabli depuis ce panneau.'
          }
          confirmLabel={isMessage ? 'Retirer' : 'Supprimer'}
          zIndex={70}
          onCancel={() => setConfirmRemove(false)}
          onConfirm={() => {
            setConfirmRemove(false);
            void run('remove');
          }}
        />
      )}
    </>
  );
}

const heading = { fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 14, letterSpacing: '.1em', textTransform: 'uppercase' } as const;
const dt = { fontSize: 12, fontWeight: 700, color: 'var(--muted)', margin: 0 } as const;
const dd = { margin: 0 } as const;
