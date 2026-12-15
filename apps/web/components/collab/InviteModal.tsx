'use client';

// MC-3 — "Proposer une collab" invite modal. Replica of the prototype INVITE MODAL section
// (.dc.html lines 2802–2815): 460px ink-bordered card, hard offset shadow, recipient header,
// "CHOISIR UN PROJET" selectable rows, footer Annuler / Envoyer l'invitation — plus the story's
// inferred MESSAGE field. No emojis and no check/cross characters: the prototype's mail, close and tick glyphs map to icons.tsx.
// Reused by all four prefilled triggers (MC-1 cards, F-3 profile, DR-3 work, DR-6 illustration).
// Round 2 (Mode A multi-recipient): when launched WITHOUT a recipient (from /contacts) the modal
// enters picker mode. Contacts-DM follow-up (2026-07-26): that picker's "Contacts" dropdown is
// retired for the shared ReachableUserSearch + removable chips (same idiom as NewConversationModal) —
// idle it lists the sender's contacts, typing reaches anyone reachable. Selection contract unchanged:
// still `toUsers: string[]` on POST /invitations.
import { useEffect, useRef, useState } from 'react';
import {
  INVITATION_MESSAGE_MAX,
  type ApiError,
  type CreateInvitationsResponse,
  type InvitationSendStatus,
  type ProjectSummary,
  type ReachableUser,
} from '@encre-et-plume/shared';
import { getMyProjects, createInvitation, requestToJoin } from '../../lib/api';
import { useScrollLock } from '../../lib/useScrollLock';
import ReachableUserSearch from '../messaging/ReachableUserSearch';
import { CheckIcon, XIcon } from '../icons';

export interface InviteRecipient {
  userId: string;
  name: string;
  avatarUrl: string | null;
  subtitle: string | null; // « role, location » line, composed by each trigger
}

// From-work launch (DR-3): the work's title + its creators (viewer excluded), so the proposer can
// choose the collaboration instead of being forced onto the first creator.
export interface InviteFromWork {
  workId: string;
  title: string;
  creators: InviteRecipient[];
  /** MC-3 Mode B: the project takes join requests (CS-2 « Demandes de collaboration »). */
  collabOpen?: boolean;
  /** The viewer is already in the team: nothing to join. */
  member?: boolean;
}

type ProjectsState =
  | { status: 'loading' }
  | { status: 'ready'; items: ProjectSummary[] }
  | { status: 'error' };

// Same focus-trap pattern as SupprimerCompteModal / CguReconsentModal.
function focusTrap(e: React.KeyboardEvent, dialogRef: React.RefObject<HTMLDivElement | null>) {
  if (e.key !== 'Tab' || !dialogRef.current) return;
  const focusable = Array.from(
    dialogRef.current.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  );
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (e.shiftKey) {
    if (document.activeElement === first) {
      e.preventDefault();
      last.focus();
    }
  } else if (document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

// Halftone placeholder disc for a missing avatar (prototype var(--tone) disc).
const avatarDisc = (avatarUrl: string | null): React.CSSProperties => ({
  width: 34,
  height: 34,
  borderRadius: '50%',
  border: '1px solid var(--line)',
  flex: 'none',
  background: avatarUrl ? `center/cover url(${avatarUrl})` : 'var(--tone)',
});

// Cover thumb for a project row (prototype halftone rectangles when cover is null).
const coverThumb = (cover: string | null): React.CSSProperties => ({
  width: 36,
  height: 46,
  border: '1px solid var(--line)',
  borderRadius: 4,
  flex: 'none',
  ...(cover
    ? { background: `center/cover url(${cover})` }
    : {
        backgroundColor: 'var(--accent)',
        backgroundImage:
          'radial-gradient(rgba(22,19,15,.5) 1.3px,transparent 1.4px),linear-gradient(150deg,var(--ink) 42%,var(--accent) 42%)',
        backgroundSize: 'var(--dot) var(--dot),cover',
      }),
});

const sectionLabel: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 700,
  color: 'var(--ink2)',
  marginBottom: 11,
  letterSpacing: '.02em',
};

// Shared row shell for the from-work collaboration-choice radios (mirrors the project rows).
const choiceRow: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 11,
  border: '1px solid var(--line)',
  borderRadius: 4,
  padding: '10px 12px',
  marginBottom: 9,
};

const footerBtn: React.CSSProperties = {
  fontSize: 14,
  fontWeight: 700,
  border: '1px solid var(--line)',
  borderRadius: 4,
  padding: '9px 18px',
  minHeight: 44,
  cursor: 'pointer',
  fontFamily: 'inherit',
};

// Per-recipient result labels for the picker success view (plan §F1).
const RESULT_LABEL: Record<InvitationSendStatus, string> = {
  sent: 'Envoyée',
  duplicate: 'Déjà une proposition en attente',
  unavailable: 'Indisponible',
  self: 'Indisponible',
};

export default function InviteModal({
  recipient,
  fromWork,
  defaultProjectId,
  defaultProjectTitle,
  onClose,
}: {
  recipient?: InviteRecipient;
  fromWork?: InviteFromWork;
  /** CS-10 — launched from a project's "Gérer le groupe": preselect that project. */
  defaultProjectId?: string;
  /**
   * CS-10 F15-R2 — `GET /projects/mine` is OWNER-scoped, so a co-leader's picker came back without
   * the very project they are allowed to invite on (blank list, nothing to send). Deviation D5b:
   * append the current project rather than widening `/projects/mine`, whose three other consumers
   * (appels picker, workspace, projets) have owner-shaped server-side authz behind them.
   */
  defaultProjectTitle?: string;
  onClose: () => void;
}) {
  const isFromWork = !!fromWork;
  // "Picker" = the /contacts launch (pool = whoever the sender picks in the reachable-user search).
  // From-work is its own multi-mode whose pool is the passed work creators. Both share the
  // selection / results plumbing below.
  const picker = !recipient && !isFromWork;
  // From-work only: « Rejoindre ce projet » (Mode B, the whole team, the leaders decide) or another collaboration.
  const [mode, setMode] = useState<'join' | 'other'>('other');
  const joining = isFromWork && mode === 'join';
  const multiMode = (picker || isFromWork) && !joining;

  const [projects, setProjects] = useState<ProjectsState>({ status: 'loading' });
  const [projectId, setProjectId] = useState<string | null>(defaultProjectId ?? null);
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A duplicate result is terminal for this recipient — lock the send button (prefilled mode).
  const [locked, setLocked] = useState(false);

  // Multi-mode selection + per-recipient send results. From-work toggles ids in its fixed creator
  // pool (a single-creator work preselects that lone creator); the picker owns the people it picked.
  const [creatorIds, setCreatorIds] = useState<string[]>(
    fromWork && fromWork.creators.length === 1 ? [fromWork.creators[0].userId] : [],
  );
  const [picked, setPicked] = useState<ReachableUser[]>([]);
  const [results, setResults] = useState<CreateInvitationsResponse['results'] | null>(null);

  const selected = picker ? picked.map((p) => p.id) : creatorIds;

  // The recipient pool feeding the results naming: the picked people (picker) or the work's
  // creators (from-work). Prefilled mode has no pool.
  const pool: { userId: string; name: string }[] = isFromWork
    ? fromWork.creators.map((c) => ({ userId: c.userId, name: c.name }))
    : picked.map((p) => ({ userId: p.id, name: p.name }));

  const toggleRecipient = (id: string) =>
    setCreatorIds((cur) => (cur.includes(id) ? cur.filter((v) => v !== id) : [...cur, id]));

  useScrollLock();
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = 'invite-modal-title';
  const errorId = 'invite-modal-error';

  useEffect(() => {
    let cancelled = false;
    getMyProjects()
      .then((res) => !cancelled && setProjects({ status: 'ready', items: res.items }))
      .catch(() => !cancelled && setProjects({ status: 'error' }));
    return () => {
      cancelled = true;
    };
  }, []);

  // Move focus into the dialog on open.
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      onClose();
      return;
    }
    focusTrap(e, dialogRef);
  };

  const toUsers = multiMode ? selected : recipient ? [recipient.userId] : [];

  async function handleSend() {
    if (sending || locked) return;
    if (joining) {
      setSending(true);
      setError(null);
      try {
        await requestToJoin(fromWork.workId, message.trim() || undefined);
        setSent(true);
      } catch (err) {
        setError((err as ApiError)?.message ?? 'Une erreur est survenue. Veuillez réessayer.');
      } finally {
        setSending(false);
      }
      return;
    }
    if (multiMode && selected.length === 0) {
      setError('Sélectionnez au moins une personne.');
      return;
    }
    setSending(true);
    setError(null);
    try {
      const res = await createInvitation({
        kind: 'direct',
        toUsers,
        ...(projectId ? { projectId } : {}),
        ...(message.trim() ? { message: message.trim() } : {}),
      });
      if (multiMode) {
        setResults(res.results);
        return;
      }
      // Prefilled single recipient — one result in the envelope.
      const status = res.results[0]?.status;
      if (status === 'sent') {
        setSent(true);
      } else if (status === 'duplicate') {
        setError('Une proposition est déjà en attente pour ce créateur.');
        setLocked(true);
      } else {
        setError('Ce créateur ne peut pas recevoir de proposition pour le moment.');
      }
    } catch (err) {
      setError((err as ApiError).message ?? 'Une erreur est survenue. Veuillez réessayer.');
    } finally {
      setSending(false);
    }
  }

  // D5b: `/projects/mine` is owner-scoped, so the preselected project may be missing for a
  // co-leader — append it (already checked) so it is visible and sendable.
  const ownedProjects = projects.status === 'ready' ? projects.items : [];
  const pickerProjects: ProjectSummary[] =
    defaultProjectId && defaultProjectTitle && !ownedProjects.some((p) => p.id === defaultProjectId)
      ? [...ownedProjects, { id: defaultProjectId, title: defaultProjectTitle, meta: '', cover: null }]
      : ownedProjects;

  // Map recipient id → display name for the multi-mode result list.
  const nameById = new Map(pool.map((p) => [p.userId, p.name]));
  const sendLabel = joining ? 'Envoyer la demande' : toUsers.length >= 2 ? 'Envoyer les invitations' : "Envoyer l'invitation";

  return (
    <div
      // Overlay — click outside closes (prototype pattern).
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 70,
        background: 'rgba(22,19,15,.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        style={{
          width: 460,
          maxWidth: '100%',
          maxHeight: 'calc(100dvh - 48px)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          background: 'var(--card)',
          border: '1px solid var(--line)',
          borderRadius: 4,
          boxShadow: 'none',
        }}
      >
        {/* Header — in prefilled mode this IS the read-only recipient field. */}
        <div
          style={{
            flex: 'none',
            display: 'flex',
            alignItems: 'center',
            gap: 11,
            padding: '15px 18px',
            borderBottom: '1px solid var(--line)',
          }}
        >
          {recipient && <span aria-hidden="true" style={avatarDisc(recipient.avatarUrl)} />}
          <div style={{ minWidth: 0 }}>
            <div
              id={titleId}
              style={{
                fontFamily: 'var(--font-display)',
                fontSize: 19,
                textTransform: 'uppercase',
                lineHeight: 1,
              }}
            >
              {recipient ? `Inviter ${recipient.name}` : 'Proposer une collab'}
            </div>
            {recipient?.subtitle && (
              <div style={{ fontSize: 12, color: 'var(--ink2)', marginTop: 2 }}>{recipient.subtitle}</div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            style={{
              marginLeft: 'auto',
              background: 'none',
              border: 'none',
              color: 'var(--ink2)',
              cursor: 'pointer',
              padding: 4,
              display: 'inline-flex',
            }}
          >
            <XIcon size={18} />
          </button>
        </div>

        <div style={{ flex: '1 1 auto', overflowY: 'auto' }}>
        {results ? (
          // Picker success — one line per recipient with its send result (plan §F1).
          <div style={{ padding: '22px 18px' }}>
            <ul role="status" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {results.map((r) => (
                <li key={r.toUser} style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'space-between', flexWrap: 'wrap' }}>
                  <b style={{ fontSize: 14 }}>{nameById.get(r.toUser) ?? r.toUser}</b>
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 700,
                      border: `2px solid ${r.status === 'sent' ? '#1f8a5b' : 'var(--ink2)'}`,
                      color: r.status === 'sent' ? '#1f8a5b' : 'var(--ink2)',
                      borderRadius: 4,
                      padding: '2px 9px',
                    }}
                  >
                    {RESULT_LABEL[r.status]}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : sent ? (
          // Prefilled success state — body replaced by confirmation.
          <div style={{ padding: '28px 18px' }}>
            <p role="status" style={{ fontSize: 15, fontWeight: 700, margin: 0, lineHeight: 1.5 }}>
              {joining
                ? `Demande envoyée à l’équipe de « ${fromWork.title} ». La direction du groupe décidera.`
                : `Proposition envoyée à ${recipient?.name ?? ''}.`}
            </p>
          </div>
        ) : (
          <div style={{ padding: '16px 18px' }}>
            {isFromWork && (
              // From-work: let the proposer choose the collaboration instead of forcing one path. Mode B
              // (« Rejoindre ce projet ») is offered while the project takes requests (CS-2 toggle).
              <>
                <div style={sectionLabel}>TYPE DE COLLABORATION</div>
                <div role="radiogroup" aria-label="Type de collaboration" style={{ marginBottom: 14 }}>
                  {(
                    [
                      ['join', `Rejoindre ce projet « ${fromWork.title} »`],
                      ['other', 'Proposer une autre collaboration'],
                    ] as const
                  ).map(([key, label]) => {
                    const disabled = key === 'join' && (!fromWork.collabOpen || !!fromWork.member);
                    const on = mode === key;
                    const pick = () => {
                      if (disabled) return;
                      setMode(key);
                      setError(null);
                    };
                    return (
                      <div
                        key={key}
                        role="radio"
                        aria-checked={on}
                        aria-disabled={disabled || undefined}
                        tabIndex={disabled ? -1 : 0}
                        onClick={pick}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            pick();
                          }
                        }}
                        style={{
                          ...choiceRow,
                          cursor: disabled ? 'not-allowed' : 'pointer',
                          ...(disabled && { opacity: 0.55 }),
                          ...(on && { border: '2px solid var(--accent)', background: 'var(--accent-soft)' }),
                        }}
                      >
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <b style={{ fontSize: 14 }}>{label}</b>
                          {disabled && (
                            <div style={{ fontSize: 12, color: 'var(--ink2)', fontWeight: 700 }}>
                              {fromWork.member ? 'Vous faites déjà partie de ce projet.' : "Ce projet n'accepte pas de demandes pour le moment."}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {joining && (
              // Mode B: the recipient is the work's whole team, not individually selectable (story).
              <div style={{ marginBottom: 16 }}>
                <div style={sectionLabel}>ÉQUIPE</div>
                <div style={{ ...choiceRow, marginBottom: 6 }}>
                  <b style={{ fontSize: 14 }}>Toute l’équipe de « {fromWork.title} »</b>
                </div>
                <p style={{ fontSize: 12, color: 'var(--ink2)', margin: 0, lineHeight: 1.5 }}>
                  Toute l&apos;équipe est prévenue. La direction du groupe décide : chaque responsable doit accepter.
                </p>
              </div>
            )}

            {multiMode && (
              // Recipient picker (Mode A multi-select). From-work: the small, scoped creator pool is
              // shown as inline selectable rows (cherry-pick one or several). Picker (/contacts):
              // the shared reachable-user search + removable chips.
              <>
                <div style={sectionLabel} id="invite-recipients-label">
                  DESTINATAIRES
                </div>
                {isFromWork ? (
                  <div role="group" aria-labelledby="invite-recipients-label" style={{ marginBottom: 16 }}>
                    {fromWork.creators.map((c) => {
                      const sel = selected.includes(c.userId);
                      return (
                        <div
                          key={c.userId}
                          role="checkbox"
                          aria-checked={sel}
                          tabIndex={0}
                          onClick={() => toggleRecipient(c.userId)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              toggleRecipient(c.userId);
                            }
                          }}
                          style={{
                            ...choiceRow,
                            cursor: 'pointer',
                            border: `2px solid ${sel ? 'var(--accent)' : 'var(--ink)'}`,
                            background: sel ? 'var(--accent-soft)' : 'var(--card)',
                          }}
                        >
                          <span aria-hidden="true" style={avatarDisc(c.avatarUrl)} />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <b style={{ fontSize: 14 }}>{c.name}</b>
                            {c.subtitle && (
                              <div style={{ fontSize: 12, color: 'var(--ink2)' }}>{c.subtitle}</div>
                            )}
                          </div>
                          <span
                            aria-hidden="true"
                            style={{
                              width: 20,
                              height: 20,
                              borderRadius: 4,
                              border: '1px solid var(--line)',
                              flex: 'none',
                              background: sel ? 'var(--accent)' : 'var(--card)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              color: '#fff',
                              fontSize: 12,
                            }}
                          >
                            {/* U-4 rule: a check mark is a pictogram, never the "✓" character. */}
                            {sel ? <CheckIcon size={12} /> : null}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div style={{ marginBottom: 16 }}>
                    <ReachableUserSearch
                      label="Ajouter des destinataires"
                      placeholder="Rechercher un contact ou un nom…"
                      excludeIds={selected}
                      onPick={(u) => setPicked((cur) => (cur.some((p) => p.id === u.id) ? cur : [...cur, u]))}
                    />
                    {picked.length > 0 && (
                      <ul
                        aria-label="Personnes sélectionnées"
                        style={{ display: 'flex', flexWrap: 'wrap', gap: 8, listStyle: 'none', margin: '10px 0 0', padding: 0 }}
                      >
                        {picked.map((p) => (
                          <li
                            key={p.id}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 700, border: '1px solid var(--line)', borderRadius: 999, padding: '4px 6px 4px 12px', background: 'var(--paper)', minHeight: 36 }}
                          >
                            {p.name}
                            <button
                              type="button"
                              onClick={() => setPicked((cur) => cur.filter((s) => s.id !== p.id))}
                              aria-label={`Retirer ${p.name}`}
                              style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: 28, minHeight: 28, border: 'none', background: 'none', color: 'var(--ink2)', cursor: 'pointer', padding: 0, fontFamily: 'inherit' }}
                            >
                              <XIcon size={14} />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </>
            )}

            {/* Project picker (CHOISIR UN PROJET), Mode A only. ＋ Créer un nouveau projet omitted — CS-1 seam. */}
            {!joining && (
            <>
            <div style={sectionLabel} id="invite-project-label">
              CHOISIR UN PROJET
            </div>

            {projects.status === 'loading' && pickerProjects.length === 0 && (
              <p style={{ fontSize: 13, color: 'var(--ink2)', margin: '0 0 14px' }}>Chargement…</p>
            )}

            {projects.status === 'error' && pickerProjects.length === 0 && (
              <p style={{ fontSize: 13, color: 'var(--ink2)', margin: '0 0 14px' }}>
                Impossible de charger vos projets. Vous pouvez envoyer la proposition sans projet joint.
              </p>
            )}

            {projects.status === 'ready' && pickerProjects.length === 0 && (
              <p style={{ fontSize: 13, color: 'var(--ink2)', margin: '0 0 14px', lineHeight: 1.5 }}>
                Aucun projet pour l&apos;instant. Vous pouvez envoyer la proposition sans projet joint.
              </p>
            )}

            {pickerProjects.length > 0 && (
              <div
                role="radiogroup"
                aria-labelledby="invite-project-label"
                style={{ marginBottom: 14 }}
              >
                {pickerProjects.map((project) => {
                  const selected = projectId === project.id;
                  return (
                    <div
                      key={project.id}
                      role="radio"
                      aria-checked={selected}
                      tabIndex={0}
                      onClick={() => setProjectId((cur) => (cur === project.id ? null : project.id))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setProjectId((cur) => (cur === project.id ? null : project.id));
                        }
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 11,
                        border: `2px solid ${selected ? 'var(--accent)' : 'var(--ink)'}`,
                        borderRadius: 4,
                        padding: '10px 12px',
                        marginBottom: 9,
                        cursor: 'pointer',
                        background: selected ? 'var(--accent-soft)' : 'var(--card)',
                      }}
                    >
                      <span aria-hidden="true" style={coverThumb(project.cover)} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <b style={{ fontSize: 14 }}>{project.title}</b>
                        <div style={{ fontSize: 12, color: 'var(--ink2)' }}>{project.meta}</div>
                      </div>
                      <span
                        aria-hidden="true"
                        style={{
                          width: 20,
                          height: 20,
                          borderRadius: '50%',
                          border: '1px solid var(--line)',
                          flex: 'none',
                          background: selected ? 'var(--accent)' : 'var(--card)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: '#fff',
                          fontSize: 10,
                        }}
                      >
                        {selected ? '●' : ''}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
            </>
            )}

            {/* Message (inferred, story-required). */}
            <label htmlFor="invite-message" style={{ ...sectionLabel, display: 'block', marginTop: 4 }}>
              MESSAGE
            </label>
            <textarea
              id="invite-message"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              maxLength={INVITATION_MESSAGE_MAX}
              placeholder={joining ? 'Présentez-vous à l’équipe…' : multiMode ? 'Écrivez un mot aux destinataires…' : 'Écrivez un mot à cette personne…'}
              rows={3}
              style={{
                width: '100%',
                border: '1px solid var(--line)',
                borderRadius: 4,
                padding: '10px 12px',
                fontSize: 13,
                fontFamily: 'inherit',
                background: 'var(--card)',
                color: 'var(--ink)',
                resize: 'vertical',
                boxSizing: 'border-box',
              }}
              aria-describedby={error ? errorId : undefined}
            />

            {error && (
              <p
                id={errorId}
                role="alert"
                style={{ fontSize: 13, color: 'var(--red-text)', fontWeight: 700, margin: '10px 0 0' }}
              >
                {error}
              </p>
            )}
          </div>
        )}
        </div>

        {/* Footer */}
        <div
          style={{
            flex: 'none',
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 10,
            padding: '14px 18px',
            borderTop: '1px solid var(--line)',
            background: 'var(--paper)',
          }}
        >
          {sent || results ? (
            <button
              type="button"
              onClick={onClose}
              className="ep-btn-primary"
              style={footerBtn}
            >
              Fermer
            </button>
          ) : (
            <>
              <button type="button" onClick={onClose} className="ep-btn-secondary" style={footerBtn}>
                Annuler
              </button>
              <button
                type="button"
                onClick={() => void handleSend()}
                disabled={sending || locked}
                className="ep-btn-primary"
                style={{
                  ...footerBtn,
                  opacity: sending || locked ? 0.6 : 1,
                }}
              >
                {sending ? 'Envoi…' : sendLabel}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
