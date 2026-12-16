'use client';

// AD-14: « Assistance » section of the admin console: the inbox of the help, contact and bug tickets (F-21).
// AD-1: a management table (search, sorts, filters, bulk assign and close, CSV export); the subject opens a focus-trapped panel with the
// message, the bug context, the thread (replies, internal notes, status and assignment trail) and the actions.
// The API is the authority; a stale change answers 409 and the panel reloads.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  SUPPORT_CATEGORIES,
  SUPPORT_CATEGORY_LABELS,
  SUPPORT_STATUSES,
  SUPPORT_STATUS_LABELS,
  SUPPORT_TEXT_MAX,
  SUPPORT_TRANSITIONS,
  type AdminSupportTicketDetail,
  type AdminSupportTicketItem,
  type SupportBulkAction,
  type SupportStatus,
} from '@encre-et-plume/shared';
import { adminBulk, addSupportTicketNote, getAdminSupportTicket, replyToSupportTicket, resendSupportReply, updateAdminSupportTicket } from '../../lib/api';
import { useSession } from '../../lib/session';
import { useFetchState } from '../../lib/useFetchState';
import { useModalDialog } from '../../lib/useModalDialog';
import OnBrandSelect from '../form/OnBrandSelect';
import AdminTable, { type AdminColumn, type AdminFilter } from './table/AdminTable';
import BulkDialog from './table/BulkDialog';
import Spinner from '../Spinner';
import Toast from '../Toast';

const TOAST_MS = 4000;
const fmt = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
const fmtTime = (iso: string) => new Date(iso).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Dot + text (never colour-only): filled = nouveau, outlined = ouvert, none = résolu. */
function StatusLabel({ status }: { status: SupportStatus }) {
  const dot = status === 'new' ? 'var(--accent)' : status === 'open' ? 'var(--ink)' : null;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: status === 'new' ? 700 : 500 }}>
      {dot && <span aria-hidden="true" style={{ width: 9, height: 9, borderRadius: '50%', background: status === 'new' ? dot : 'transparent', border: `2px solid ${dot}` }} />}
      {SUPPORT_STATUS_LABELS[status]}
    </span>
  );
}

const PATH = '/admin/support/tickets';
const FILTERS: AdminFilter[] = [
  { key: 'status', label: 'Statut', kind: 'multi', options: SUPPORT_STATUSES.map((v) => ({ value: v, label: SUPPORT_STATUS_LABELS[v] })) },
  { key: 'category', label: 'Catégorie', kind: 'multi', options: SUPPORT_CATEGORIES.map((v) => ({ value: v, label: SUPPORT_CATEGORY_LABELS[v] })) },
  { key: 'assigned', label: 'Pris en charge', kind: 'yesno' },
  { key: 'created', label: 'Date', kind: 'daterange' },
];

export default function SupportAdmin() {
  const [openId, setOpenId] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [bulk, setBulk] = useState<{ action: SupportBulkAction; rows: AdminSupportTicketItem[]; done: () => void } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const say = (message: string) => {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  };
  const columns: AdminColumn<AdminSupportTicketItem>[] = [
    {
      key: 'subject',
      label: 'Sujet',
      render: (t) => (
        <button type="button" className="adm-sort" aria-label={`Ouvrir le ticket de ${t.name}, ${t.subject}`} onClick={() => setOpenId(t.id)} style={{ fontWeight: 700, textAlign: 'left', overflowWrap: 'anywhere' }}>
          {t.subject}
        </button>
      ),
    },
    { key: 'category', label: 'Catégorie', sortable: true, render: (t) => SUPPORT_CATEGORY_LABELS[t.category] },
    { key: 'name', label: 'Expéditeur', sortable: true, render: (t) => <span style={{ overflowWrap: 'anywhere' }}>{t.name}</span> },
    { key: 'status', label: 'Statut', sortable: true, render: (t) => <StatusLabel status={t.status} /> },
    { key: 'assignee', label: 'Responsable', sortable: true, render: (t) => t.assigneeName ?? 'Personne' },
    { key: 'createdAt', label: 'Date', sortable: true, render: (t) => fmt(t.createdAt) },
  ];
  const run = (action: SupportBulkAction, rows: AdminSupportTicketItem[], done: () => void) => setBulk({ action, rows, done });

  return (
    <section aria-labelledby="admin-support-title">
      <h2 id="admin-support-title" className="ep-page-title" style={{ fontSize: 28, marginBottom: 14 }}>
        Assistance
      </h2>
      <AdminTable<AdminSupportTicketItem>
        path={PATH}
        title="Tickets"
        countLabel={(n) => (n === 1 ? '1 ticket' : `${n} tickets`)}
        columns={columns}
        filters={FILTERS}
        searchPlaceholder="Rechercher un ticket"
        bulkActions={[
          { label: "M'assigner", intent: 'secondary', onRun: (rows, done) => run('assign', rows, done) },
          { label: 'Clore', intent: 'success', onRun: (rows, done) => run('close', rows, done) },
        ]}
        empty="Aucun ticket"
        canExport
        refreshKey={refresh}
      />

      {bulk && (
        <BulkDialog
          title={bulk.action === 'assign' ? 'Assigner les tickets' : 'Clore les tickets'}
          confirmLabel={bulk.action === 'assign' ? "M'assigner" : 'Clore'}
          intent={bulk.action === 'assign' ? 'primary' : 'success'}
          run={() => adminBulk(PATH, { action: bulk.action, ids: bulk.rows.map((r) => r.id) })}
          labelOf={(id) => bulk.rows.find((r) => r.id === id)?.subject ?? id}
          onClose={(changed) => {
            if (changed) {
              bulk.done();
              say('Tickets mis à jour.');
            }
            setBulk(null);
          }}
        >
          <p style={{ margin: 0 }}>
            {bulk.action === 'assign'
              ? `Vous attribuer ${bulk.rows.length} ticket${bulk.rows.length > 1 ? 's' : ''} ?`
              : `Clore ${bulk.rows.length} ticket${bulk.rows.length > 1 ? 's' : ''} ? Un ticket nouveau passe d'abord par « Ouvert », puis devient « Résolu ».`}
          </p>
        </BulkDialog>
      )}

      {openId && <TicketPanel id={openId} onClose={() => setOpenId(null)} onChanged={() => setRefresh((n) => n + 1)} say={say} />}
      <Toast message={toast} />
    </section>
  );
}

function TicketPanel({ id, onClose, onChanged, say }: { id: string; onClose: () => void; onChanged: () => void; say: (m: string) => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const me = useSession().account?.id;
  const [saved, setSaved] = useState<AdminSupportTicketDetail | null>(null);
  const [text, setText] = useState('');
  const [needText, setNeedText] = useState(false);
  const [busy, setBusy] = useState(false);
  const { state, data, retry } = useFetchState(() => getAdminSupportTicket(id), [id]);
  const ticket = saved ?? data;
  useModalDialog(dialogRef, onClose, busy);

  const run = async (action: () => Promise<AdminSupportTicketDetail>, done: string, clearText = false) => {
    if (busy) return;
    setBusy(true);
    try {
      setSaved(await action());
      if (clearText) setText('');
      say(done);
      onChanged();
    } catch (err) {
      say((err as { message?: string }).message ?? "L'action a échoué.");
      setSaved(null); // the ticket moved on under us (409): reload it
      retry();
      onChanged();
    } finally {
      setBusy(false);
    }
  };
  const withText = (send: (body: string) => Promise<AdminSupportTicketDetail>, done: string) => {
    if (!text.trim()) return setNeedText(true);
    setNeedText(false);
    void run(() => send(text.trim()), done, true);
  };

  return (
    <>
      <div aria-hidden="true" onClick={() => !busy && onClose()} style={{ position: 'fixed', inset: 0, background: 'rgba(22, 19, 15, 0.65)', zIndex: 60 }} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ticket-panel-title"
        aria-busy={busy || state === 'loading'}
        style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 61, width: 'min(620px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 32px)', display: 'flex', flexDirection: 'column', background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 4 }}
      >
        <h3 id="ticket-panel-title" style={{ ...heading, padding: '16px 18px 10px', margin: 0 }}>
          Ticket d&apos;assistance
        </h3>
        <div style={{ overflowY: 'auto', padding: '0 18px 10px', fontSize: 14, lineHeight: 1.5 }}>
          {state === 'error' && !ticket ? (
            <div>
              <p style={{ color: 'var(--red-text)', fontWeight: 700, margin: '0 0 10px' }}>Impossible de charger ce ticket.</p>
              <button type="button" className="ep-btn-secondary" onClick={retry} style={{ minHeight: 44, padding: '0 16px' }}>
                Réessayer
              </button>
            </div>
          ) : !ticket ? (
            <p role="status" style={{ color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: 8 }}>
              <Spinner /> Chargement du ticket
            </p>
          ) : (
            <>
              <dl style={{ margin: '0 0 14px', display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '6px 14px' }}>
                <dt style={dt}>Catégorie</dt>
                <dd style={dd}>{SUPPORT_CATEGORY_LABELS[ticket.category]}</dd>
                <dt style={dt}>Expéditeur</dt>
                <dd style={{ ...dd, overflowWrap: 'anywhere' }}>
                  {ticket.accountSlug ? <Link href={`/${ticket.accountSlug}`} target="_blank" rel="noopener noreferrer">{ticket.name}</Link> : ticket.name}
                  <span style={{ color: 'var(--muted)' }}>{`, ${ticket.email}`}</span>
                </dd>
                <dt style={dt}>Reçu le</dt>
                <dd style={dd}>{fmtTime(ticket.createdAt)}</dd>
                <dt style={dt}>Responsable</dt>
                <dd style={dd}>{ticket.assigneeName ?? 'Personne'}</dd>
              </dl>
              <p style={{ margin: '0 0 14px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', padding: 12, border: '1px solid var(--line)', borderRadius: 4 }}>{ticket.message}</p>

              {ticket.context && (
                <dl style={{ margin: '0 0 14px', display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '6px 14px' }}>
                  {ticket.context.url && (<><dt style={dt}>Page</dt><dd style={{ ...dd, overflowWrap: 'anywhere' }}>{ticket.context.url}</dd></>)}
                  {ticket.context.userAgent && (<><dt style={dt}>Navigateur</dt><dd style={{ ...dd, overflowWrap: 'anywhere' }}>{ticket.context.userAgent}</dd></>)}
                  {ticket.context.requestId && (<><dt style={dt}>Identifiant de requête</dt><dd style={{ ...dd, overflowWrap: 'anywhere' }}>{ticket.context.requestId}</dd></>)}
                </dl>
              )}

              <h4 style={{ ...heading, fontSize: 12, margin: '0 0 6px' }}>Historique</h4>
              <ol style={{ margin: '0 0 14px', paddingLeft: 18 }}>
                {ticket.events.map((e) => (
                  <li key={e.id} style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
                    {fmtTime(e.createdAt)}, {eventLabel(e)} par {e.actorName ?? 'un compte supprimé'}
                    {e.body ? <span style={{ color: 'var(--muted)' }}>{` : ${e.body}`}</span> : null}
                    {e.kind === 'reply' && e.detail?.['delivery'] === 'pending' && (
                      <>
                        {' '}
                        <b role="status" style={{ color: 'var(--red-text)' }}>Réponse non envoyée</b>
                        {', '}
                        <button type="button" className="ep-btn-compact--dark" aria-disabled={busy} onClick={() => void run(() => resendSupportReply(id, e.id), 'Réponse renvoyée.')}>
                          Renvoyer
                        </button>
                      </>
                    )}
                  </li>
                ))}
                {ticket.events.length === 0 && <li style={{ color: 'var(--muted)' }}>Aucune action pour le moment.</li>}
              </ol>

              <label htmlFor="ticket-text" style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
                Réponse ou note interne
              </label>
              <textarea id="ticket-text" className="ep-input" rows={4} maxLength={SUPPORT_TEXT_MAX} value={text} aria-invalid={needText} aria-describedby={needText ? 'ticket-text-err' : undefined} onChange={(e) => setText(e.target.value)} style={{ width: '100%', resize: 'vertical' }} />
              {needText && (
                <p id="ticket-text-err" role="alert" style={{ color: 'var(--red-text)', fontSize: 13, margin: '4px 0 0' }}>
                  Écrivez un message avant d&apos;envoyer.
                </p>
              )}
              <p style={{ color: 'var(--muted)', fontSize: 13, margin: '4px 0 0' }}>La réponse est envoyée par e-mail à la personne. La note reste interne à l&apos;équipe.</p>
              <div style={{ margin: '14px 0 4px' }}>
                <label htmlFor="ticket-status" style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
                  Statut
                </label>
                <OnBrandSelect id="ticket-status" value={ticket.status} disabled={busy} onChange={(e) => void run(() => updateAdminSupportTicket(id, { status: e.target.value as SupportStatus, expectedStatus: ticket.status }), 'Statut enregistré.')} style={{ minHeight: 44, minWidth: 180 }}>
                  {SUPPORT_STATUSES.filter((s) => s === ticket.status || SUPPORT_TRANSITIONS[ticket.status].includes(s)).map((s) => (
                    <option key={s} value={s}>
                      {SUPPORT_STATUS_LABELS[s]}
                    </option>
                  ))}
                </OnBrandSelect>
              </div>
            </>
          )}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '10px 18px 16px', borderTop: '1px solid var(--line)' }}>
          {busy && (
            <span role="status" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginRight: 'auto', fontSize: 13, color: 'var(--muted)' }}>
              <Spinner /> Enregistrement en cours
            </span>
          )}
          {ticket && me && (
            <button type="button" className="ep-btn-secondary" aria-disabled={busy} onClick={() => void run(() => updateAdminSupportTicket(id, { assigneeId: ticket.assigneeId === me ? null : me, expectedAssigneeId: ticket.assigneeId }), ticket.assigneeId === me ? 'Ticket libéré.' : 'Ticket pris en charge.')} style={{ minHeight: 44, padding: '0 16px', marginRight: 'auto' }}>
              {ticket.assigneeId === me ? 'Ne plus suivre' : "Me l'attribuer"}
            </button>
          )}
          {ticket && (
            <>
              <button type="button" className="ep-btn-dark" aria-disabled={busy} onClick={() => withText((b) => addSupportTicketNote(id, b), 'Note ajoutée.')} style={{ minHeight: 44, padding: '0 16px' }}>
                Ajouter une note
              </button>
              <button type="button" className="ep-btn-primary" aria-disabled={busy} onClick={() => withText((b) => replyToSupportTicket(id, b), 'Réponse envoyée.')} style={{ minHeight: 44, padding: '0 16px' }}>
                Répondre par e-mail
              </button>
            </>
          )}
          <button type="button" className="ep-btn-secondary" disabled={busy} onClick={onClose} style={{ minHeight: 44, padding: '0 16px' }}>
            Fermer
          </button>
        </div>
      </div>
    </>
  );
}

function eventLabel(e: AdminSupportTicketDetail['events'][number]): string {
  if (e.kind === 'reply') return 'réponse envoyée';
  if (e.kind === 'note') return 'note interne';
  if (e.kind === 'status') return `statut passé à « ${SUPPORT_STATUS_LABELS[(e.detail?.['to'] as SupportStatus) ?? 'new']} »`;
  return e.detail?.['to'] ? `ticket attribué à ${(e.detail['toName'] as string | undefined) ?? 'un membre de l\'équipe'}` : 'ticket libéré';
}

const heading = { fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 14, letterSpacing: '.1em', textTransform: 'uppercase' } as const;
const dt = { fontSize: 12, fontWeight: 700, color: 'var(--muted)', margin: 0 } as const;
const dd = { margin: 0 } as const;
