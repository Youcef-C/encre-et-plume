'use client';

// AD-14: « Assistance » section of the admin console: the inbox of the help, contact and bug tickets (F-21).
// Same shape as « Signalements »: a filtered, paginated table; « Ouvrir » opens a focus-trapped panel with the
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
  SUPPORT_TICKET_FILTERS,
  SUPPORT_TICKET_FILTER_LABELS,
  type AdminSupportTicketDetail,
  type SupportCategory,
  type SupportStatus,
  type SupportTicketFilter,
} from '@encre-et-plume/shared';
import { addSupportTicketNote, getAdminSupportTicket, getAdminSupportTickets, replyToSupportTicket, resendSupportReply, updateAdminSupportTicket } from '../../lib/api';
import { useSession } from '../../lib/session';
import { useFetchState } from '../../lib/useFetchState';
import { useModalDialog } from '../../lib/useModalDialog';
import OnBrandSelect from '../form/OnBrandSelect';
import Parts from '../Parts';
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

export default function SupportAdmin() {
  const [status, setStatus] = useState<SupportTicketFilter>('active');
  const [category, setCategory] = useState<SupportCategory | ''>('');
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  const { state, data, retry } = useFetchState(() => getAdminSupportTickets({ status, category, page }), [status, category, page]);

  const say = (message: string) => {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  };
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  useEffect(() => {
    if (data && page > 1 && data.items.length === 0) setPage(totalPages);
  }, [data, page, totalPages]);

  return (
    <section aria-labelledby="admin-support-title">
      <h2 id="admin-support-title" className="ep-page-title" style={{ fontSize: 28, marginBottom: 14 }}>
        Assistance
      </h2>

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
        <OnBrandSelect aria-label="Filtrer par statut" value={status} onChange={(e) => { setStatus(e.target.value as SupportTicketFilter); setPage(1); }} style={{ minHeight: 44, minWidth: 200 }}>
          {SUPPORT_TICKET_FILTERS.map((f) => (
            <option key={f} value={f}>
              {SUPPORT_TICKET_FILTER_LABELS[f]}
            </option>
          ))}
        </OnBrandSelect>
        <OnBrandSelect aria-label="Filtrer par catégorie" value={category} onChange={(e) => { setCategory(e.target.value as SupportCategory | ''); setPage(1); }} style={{ minHeight: 44, minWidth: 220 }}>
          <option value="">Toutes les catégories</option>
          {SUPPORT_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {SUPPORT_CATEGORY_LABELS[c]}
            </option>
          ))}
        </OnBrandSelect>
      </div>

      {state === 'error' ? (
        <div className="ep-card" style={{ padding: 17 }}>
          <p style={{ color: 'var(--red-text)', fontWeight: 700, margin: '0 0 10px' }}>Impossible de charger les tickets.</p>
          <button type="button" className="ep-btn-secondary" onClick={retry} style={{ minHeight: 44, padding: '0 16px' }}>
            Réessayer
          </button>
        </div>
      ) : state === 'loading' || !data ? (
        <div role="status" aria-busy="true" aria-label="Chargement des tickets" className="ep-skeleton-delayed ep-card" style={{ overflow: 'hidden' }}>
          {[1, 2, 3, 4].map((i) => (
            <div key={i} aria-hidden="true" style={{ height: 58, borderBottom: '1px solid var(--line)', background: 'var(--surface2)', opacity: 0.5 + i * 0.1 }} />
          ))}
        </div>
      ) : data.items.length === 0 ? (
        <div className="ep-card" style={{ padding: 17 }}>
          <p style={{ margin: 0, color: 'var(--muted)', fontWeight: 500 }}>Aucun ticket</p>
        </div>
      ) : (
        <div className="ep-card" style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--ink)', textAlign: 'left' }}>
                {['Sujet', 'Expéditeur', 'Statut', 'Date', 'Action'].map((h) => (
                  <th key={h} scope="col" style={cell}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.items.map((t) => (
                <tr key={t.id} style={{ borderBottom: '1px solid var(--line)' }}>
                  <th scope="row" style={{ ...cell, fontWeight: 400, overflowWrap: 'anywhere' }}>
                    <Parts items={[t.subject, SUPPORT_CATEGORY_LABELS[t.category]]} />
                  </th>
                  <td style={{ ...cell, overflowWrap: 'anywhere' }}>{t.name}</td>
                  <td style={cell}>
                    <StatusLabel status={t.status} />
                  </td>
                  <td style={cell}>{fmt(t.createdAt)}</td>
                  <td style={cell}>
                    <button type="button" className="ep-btn-secondary" aria-label={`Ouvrir le ticket de ${t.name}, ${t.subject}`} onClick={() => setOpenId(t.id)} style={{ minHeight: 44, padding: '0 16px' }}>
                      Ouvrir
                    </button>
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

      {openId && <TicketPanel id={openId} onClose={() => setOpenId(null)} onChanged={retry} say={say} />}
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
const cell = { padding: '10px 14px' } as const;
