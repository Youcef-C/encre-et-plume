'use client';

// MC-4X — "Voir l'appel" modal, replica of the redesign P5 dialog: the call title in the header row,
// eyebrow + "Clôture le …", author line, "Le projet" description, a 2-col facts grid (Postes / Format /
// Genres), "Pièces jointes" thumbs + PDF chips, the ÉQUIPE list (req6), then a surface2 footer with the
// same gated Candidater as the board card (or the owner's Éditer / Clôturer / Supprimer). Fetches
// GET /calls/:id. Esc / overlay close, focus trap, role=dialog.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { CALL_FORMAT_LABELS, CREATOR_ROLES, GENRES, type CallDetail, type ApiError } from '@encre-et-plume/shared';
import { getCallDetail, deleteCall, closeCall } from '../../lib/api';
import { useScrollLock } from '../../lib/useScrollLock';
import { roleGateHint, ROLE_LABEL } from '../../lib/calls';
import { formatBytes } from '../../lib/format';
import { FileTextIcon } from '../icons';
import PostCallModal from './PostCallModal';
import StatusBadge from '../candidatures/StatusBadge';
import { PersonAvatar } from '../trouver/PartnerCard';
import { POST_LABEL, closedBadge } from './CallBoardCard';
import {
  ModalHeader,
  bodyStyle,
  focusTrap,
  footerBtn,
  footerStyle,
  overlayStyle,
  panelStyle,
  sectionLabel,
} from './modalShell';
import Parts from '../Parts';

const dateFmt = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long' });
const fmtDate = (iso: string) => dateFmt.format(new Date(iso));

const fact = (label: string, value: React.ReactNode) => (
  <span>
    <span style={{ color: 'var(--muted)' }}>{label}</span>
    <br />
    <b>{value}</b>
  </span>
);

type State =
  | { status: 'loading' }
  | { status: 'ready'; call: CallDetail }
  | { status: 'error' };

export default function CallDetailModal({
  callId,
  onClose,
  onCandidater,
  onChanged,
  onDeleted,
}: {
  callId: string;
  onClose: () => void;
  onCandidater: (call: CallDetail) => void;
  // Round 3 (F3-3): owner edit/delete ripples for the host page (selector/board refetch). No-op defaults.
  onChanged?: () => void;
  onDeleted?: () => void;
}) {
  useScrollLock();
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = 'call-detail-title';
  const hintId = 'call-detail-role-hint';
  const [state, setState] = useState<State>({ status: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // MC-4 amendment: end-a-call-early confirm/pending/error, separate from delete.
  const [closeConfirming, setCloseConfirming] = useState(false);
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);

  async function handleDelete() {
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteCall(callId);
      onDeleted?.();
      onClose();
    } catch (err) {
      setDeleting(false);
      setDeleteError((err as ApiError).message ?? 'Suppression impossible.');
    }
  }

  // MC-4 amendment: PATCH { status: 'closed' } — keeps accepted collaborators, stops new applications.
  // On success reflect the closed state in-place (refetch) and ripple to the host page.
  async function handleCloseCall() {
    setClosing(true);
    setCloseError(null);
    try {
      await closeCall(callId);
      setCloseConfirming(false);
      setClosing(false);
      setReloadKey((k) => k + 1);
      onChanged?.();
    } catch (err) {
      setClosing(false);
      setCloseError((err as ApiError).message ?? 'Clôture impossible.');
    }
  }

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    getCallDetail(callId)
      .then((call) => !cancelled && setState({ status: 'ready', call }))
      .catch(() => !cancelled && setState({ status: 'error' }));
    return () => {
      cancelled = true;
    };
  }, [callId, reloadKey]);

  const call = state.status === 'ready' ? state.call : null;
  const closed = call?.status === 'closed';
  const showGate = call && !closed && !call.isOwner;

  const genreLabels = call ? call.genres.map((id) => GENRES.find((g) => g.id === id)?.fr ?? id) : [];
  const formatParts = call ? [call.format ? CALL_FORMAT_LABELS[call.format] : null, call.scope].filter(Boolean) : [];
  const authorPost = call ? POST_LABEL[call.direction === 'writerSeeksIllustrator' ? 'scenariste' : 'dessinateur'] : '';

  return (
    <>
      <div onClick={onClose} style={overlayStyle}>
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              onClose();
              return;
            }
            focusTrap(e, dialogRef);
          }}
          style={panelStyle(420)}
        >
          <ModalHeader id={titleId} title={call ? call.title : 'Détail de l’appel'} onClose={onClose} closeLabel="Fermer la fenêtre" />

          {state.status === 'loading' && (
            <div role="status" aria-label="Chargement du détail…" style={bodyStyle}>
              <div className="ep-skeleton-delayed" style={{ height: 16, width: '60%', background: 'var(--chip)', borderRadius: 4 }} />
              <div className="ep-skeleton-delayed" style={{ height: 120, background: 'var(--chip)', borderRadius: 4, opacity: 0.6 }} />
            </div>
          )}

          {state.status === 'error' && (
            <div role="alert" style={bodyStyle}>
              <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: 0 }}>
                Impossible de charger le détail de l&apos;appel.
              </p>
              <button type="button" onClick={() => setReloadKey((k) => k + 1)} className="ep-btn-primary" style={{ alignSelf: 'flex-start' }}>
                Réessayer
              </button>
            </div>
          )}

          {call && (
            <div style={bodyStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.05em', color: 'var(--red-text)', minWidth: 0 }}>
                  {call.heading}
                </span>
                <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--muted2)', flex: 'none' }}>
                  {closed ? <span style={closedBadge}>Clôturé</span> : call.deadline ? `Clôture le ${fmtDate(call.deadline)}` : null}
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 9, fontSize: 12, color: 'var(--muted)', flexWrap: 'wrap' }}>
                <PersonAvatar url={call.authorAvatar} name={call.authorName} size={26} />
                <b style={{ color: 'var(--ink)' }}>{call.authorName}</b>
                <span>{authorPost}</span>
                <Parts
                  peers
                  items={[
                    `Publié le ${fmtDate(call.createdAt)}`,
                    <>
                      <b>{call.applicationCount}</b> candidatures
                    </>,
                  ]}
                />
              </div>

              <div style={sectionLabel}>Le projet</div>
              <p style={{ fontSize: 12, lineHeight: 1.55, color: 'var(--muted)', margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                {call.description}
              </p>

              {/* Facts grid — Postes carries §8 accepted / sought per role. */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 9, fontSize: 12 }}>
                {fact(
                  'Postes',
                  CREATOR_ROLES.filter((r) => (call.seats[r] ?? 0) > 0).map((r) => (
                    <span key={r} style={{ display: 'block' }}>
                      {ROLE_LABEL[r]} : {call.acceptedByRole[r] ?? 0}/{call.seats[r]}
                    </span>
                  )),
                )}
                {formatParts.length > 0 && fact('Format', <Parts items={formatParts} />)}
                {genreLabels.length > 0 && fact('Genres', genreLabels.join(', '))}
              </div>

              {(call.samples.length > 0 || call.documents.length > 0) && (
                <>
                  <div style={sectionLabel}>Pièces jointes</div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    {call.samples.map((src, i) => (
                      <a key={src} href={src} target="_blank" rel="noopener noreferrer" style={{ display: 'block', flex: 'none' }}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={src}
                          alt={`Visuel d'exemple ${i + 1}, ${call.title}`}
                          style={{ width: 44, height: 56, objectFit: 'cover', border: '1px solid var(--line)', borderRadius: 4, display: 'block', background: 'var(--thumb)' }}
                        />
                      </a>
                    ))}
                    {call.documents.map((doc, i) => (
                      <a
                        key={doc.url}
                        href={doc.url}
                        download
                        rel="noopener noreferrer"
                        className="ap-tap"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          fontSize: 11,
                          fontWeight: 700,
                          color: 'var(--ink)',
                          border: '1px solid var(--line)',
                          borderRadius: 4,
                          padding: '6px 10px',
                          textDecoration: 'none',
                        }}
                      >
                        <FileTextIcon size={13} />
                        <Parts items={[`Document ${i + 1}`, `PDF ${formatBytes(doc.size)}`]} />
                      </a>
                    ))}
                  </div>
                </>
              )}

              {/* ÉQUIPE — req6: author + accepted project collaborators + accepted applicants. */}
              {call.team.length > 0 && (
                <>
                  <div style={sectionLabel}>ÉQUIPE</div>
                  <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {call.team.map((member) => (
                      <li key={member.userId} style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                        <PersonAvatar url={member.avatarUrl} name={member.name} size={26} />
                        <span style={{ minWidth: 0, flex: 1 }}>
                          <b style={{ display: 'block', fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {member.name}
                          </b>
                          {member.role && <span style={{ fontSize: 11, color: 'var(--muted2)' }}>{ROLE_LABEL[member.role]}</span>}
                        </span>
                        <Link
                          href={`/${member.slug}`}
                          className="ep-btn-compact ep-btn-compact--secondary ap-tap"
                          style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none', flex: 'none' }}
                        >
                          Profil
                        </Link>
                      </li>
                    ))}
                  </ul>
                </>
              )}

              {/* Role-gate hint, referenced by the disabled footer button. */}
              {showGate && !call.hasApplied && !call.viewerHasRole && (
                <p id={hintId} style={{ fontSize: 11, color: 'var(--muted)', margin: 0 }}>
                  {roleGateHint(call.seekingRoles)}
                </p>
              )}
            </div>
          )}

          {/* Footer — same Candidater gating as the board card. */}
          {call && (
            <div style={footerStyle}>
              {confirming ? (
                // Round 3 (F3-3): inline on-brand delete confirm — MC-6 pattern, no window.confirm.
                <div role="group" aria-label="Confirmer la suppression de l'appel" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 7, width: '100%' }}>
                  <span style={{ fontSize: 12, color: 'var(--muted)', width: '100%' }}>Supprimer cet appel et ses candidatures ?</span>
                  <button type="button" onClick={() => void handleDelete()} disabled={deleting} className="ep-btn-danger" style={footerBtn}>
                    Confirmer la suppression
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirming(false);
                      setDeleteError(null);
                    }}
                    disabled={deleting}
                    className="ep-btn-secondary"
                    style={footerBtn}
                  >
                    Annuler
                  </button>
                  {deleteError && (
                    <span role="alert" style={{ width: '100%', fontSize: 12, fontWeight: 700, color: 'var(--red-text)' }}>
                      {deleteError}
                    </span>
                  )}
                </div>
              ) : closeConfirming ? (
                // MC-4 amendment: inline on-brand close-early confirm (same pattern as delete).
                <div role="group" aria-label="Confirmer la clôture de l'appel" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 7, width: '100%' }}>
                  <span style={{ fontSize: 12, color: 'var(--muted)', width: '100%' }}>
                    Clôturer cet appel ? Les collaborateurs acceptés sont conservés.
                  </span>
                  <button type="button" onClick={() => void handleCloseCall()} disabled={closing} className="ep-btn-primary" style={footerBtn}>
                    {closing ? 'Clôture…' : 'Confirmer la clôture'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCloseConfirming(false);
                      setCloseError(null);
                    }}
                    disabled={closing}
                    className="ep-btn-secondary"
                    style={footerBtn}
                  >
                    Annuler
                  </button>
                  {closeError && (
                    <span role="alert" style={{ width: '100%', fontSize: 12, fontWeight: 700, color: 'var(--red-text)' }}>
                      {closeError}
                    </span>
                  )}
                </div>
              ) : (
                <>
                  <button type="button" onClick={onClose} className="ep-btn-secondary" style={footerBtn}>
                    Fermer
                  </button>

                  {call.isOwner ? (
                    // Owner controls (D12): Éditer + Clôturer only on open calls; Supprimer always.
                    <>
                      {closed && <span style={{ ...closedBadge, alignSelf: 'center' }}>Clôturé</span>}
                      {!closed && (
                        <button type="button" onClick={() => setEditing(true)} className="ep-btn-secondary" style={footerBtn}>
                          Éditer
                        </button>
                      )}
                      {!closed && (
                        <button
                          type="button"
                          onClick={() => {
                            setCloseError(null);
                            setCloseConfirming(true);
                          }}
                          className="ep-btn-primary"
                          style={footerBtn}
                        >
                          Clôturer l&apos;appel
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteError(null);
                          setConfirming(true);
                        }}
                        className="ep-btn-danger-outline"
                        style={footerBtn}
                      >
                        Supprimer
                      </button>
                    </>
                  ) : call.hasApplied && (call.myApplicationStatus === 'accepted' || call.myApplicationStatus === 'rejected') ? (
                    // MC-14: a decided application shows its real status even after the call auto-closed.
                    <span style={{ alignSelf: 'center' }}>
                      <StatusBadge status={call.myApplicationStatus} />
                    </span>
                  ) : closed ? (
                    <span style={{ ...closedBadge, alignSelf: 'center' }}>Clôturé</span>
                  ) : call.hasApplied ? (
                    <span
                      style={{
                        ...footerBtn,
                        fontWeight: 700,
                        color: 'var(--ink)',
                        background: 'var(--chip)',
                        borderRadius: 4,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      Candidature envoyée
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={call.viewerHasRole ? () => onCandidater(call) : undefined}
                      disabled={!call.viewerHasRole}
                      aria-describedby={call.viewerHasRole ? undefined : hintId}
                      className="ep-btn-primary"
                      style={footerBtn}
                    >
                      Candidater
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Round 3: owner edit — the shared form in pre-filled edit mode; own overlay stacks above. */}
      {editing && call && (
        <PostCallModal
          onClose={() => setEditing(false)}
          onCreated={() => {}}
          edit={{ callId, initial: call }}
          onUpdated={() => {
            setEditing(false);
            setReloadKey((k) => k + 1);
            onChanged?.();
          }}
        />
      )}
    </>
  );
}
