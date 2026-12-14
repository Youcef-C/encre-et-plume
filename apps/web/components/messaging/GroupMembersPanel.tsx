'use client';

// MC-12 — "Gérer le groupe" members panel for a STANDALONE group (conv.projectId === null).
// Inferred screen composed from the MC-9 widget tokens + the prototype's member-row / "＋ Ajouter"
// patterns. Swaps the thread body inside the same widget frame (list→thread navigation pattern):
// a back button returns to the conversation. Shows the participant list (avatar + profile link);
// the creator (conv.createdBy === myId) additionally gets "Ajouter" (searchable contacts select)
// and "Retirer" per other member; every member gets "Quitter le groupe". Add/kick/leave are
// optimistic in the provider (rollback on error) and surface a role="alert" inline error here.
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { GROUP_NAME_MAX_LENGTH, type ReachableUser, type ConversationItem } from '@encre-et-plume/shared';
import { useMessaging } from '../../lib/messaging';
import ReachableUserSearch from './ReachableUserSearch';
import { ChevronLeftIcon } from '../icons';
import { dotAvatar } from '../oeuvre/Sidebar';

const ERROR_TEXT = 'Une erreur est survenue. Veuillez réessayer.';

// The widget's section label (redesign: 10px, tracked, uppercase, muted2).
const label: React.CSSProperties = {
  display: 'block',
  fontSize: 10,
  letterSpacing: '.14em',
  textTransform: 'uppercase',
  color: 'var(--muted2)',
  fontWeight: 700,
  marginBottom: 7,
};

// ─── focus-trapped confirm dialog (reuses the NewConversationModal / BlockConfirmModal pattern) ──
function ConfirmDialog({
  titleId,
  title,
  body,
  confirmLabel,
  busy,
  onCancel,
  onConfirm,
}: {
  titleId: string;
  title: string;
  body: string;
  confirmLabel: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    confirmRef.current?.focus();
  }, []);

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onCancel();
      return;
    }
    if (e.key !== 'Tab' || !ref.current) return;
    const focusable = Array.from(
      ref.current.querySelectorAll<HTMLElement>('button:not([disabled])'),
    );
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  return (
    <div
      onClick={onCancel}
      style={{ position: 'fixed', inset: 0, zIndex: 90, background: 'rgba(22,19,15,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
        style={{ width: 320, maxWidth: '100%', background: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--ink)', borderRadius: 4, overflow: 'hidden' }}
      >
        {/* Two buttons only (Annuler / confirm) so the focus trap cycles between them; Escape cancels. */}
        <div id={titleId} style={{ padding: '11px 14px', borderBottom: '1px solid var(--line)', fontFamily: 'var(--font-display)', fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase' }}>
          {title}
        </div>
        <p style={{ fontSize: 12, lineHeight: 1.55, color: 'var(--muted)', margin: 0, padding: '13px 14px' }}>{body}</p>
        <div style={{ display: 'flex', gap: 7, padding: '11px 14px', borderTop: '1px solid var(--line)', background: 'var(--surface2)' }}>
          <button type="button" onClick={onCancel} className="ep-btn-secondary msg-tap" style={{ flex: 1, fontSize: 12, padding: 9 }}>
            Annuler
          </button>
          <button ref={confirmRef} type="button" onClick={onConfirm} disabled={busy} className="ep-btn-danger msg-tap" style={{ flex: 1, fontSize: 12, padding: 9 }}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

type Confirm =
  | { kind: 'kick'; userId: string; name: string }
  | { kind: 'leave' };

export default function GroupMembersPanel({
  conv,
  myId,
  onBack,
}: {
  conv: ConversationItem;
  myId: string | null;
  onBack: () => void;
}) {
  const { addParticipant, removeParticipant, leaveGroup, renameGroup } = useMessaging();
  const isCreator = conv.createdBy != null && conv.createdBy === myId;

  const [busy, setBusy] = useState<null | 'add' | 'leave' | 'rename' | string>(null); // string = kicking that userId
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  // Follow-up 5b: the group name is optional at creation, so the creator sets/changes it here. Seeded
  // from `customName` (the group's OWN name) — never from the participant-derived title, so an
  // unnamed group opens on an empty field instead of one pre-filled with something nobody typed.
  const [name, setName] = useState(conv.customName ?? '');

  const memberIds = useMemo(() => conv.participants.map((p) => p.userId), [conv.participants]);

  // MC-13 direct add: a picked reachable user (contact or not) goes straight into the group.
  async function handlePick(u: ReachableUser) {
    if (busy) return;
    setError(null);
    setBusy('add');
    try {
      await addParticipant(conv.id, { userId: u.id, slug: u.slug, name: u.name, avatarUrl: u.avatarUrl });
    } catch {
      setError(ERROR_TEXT);
    } finally {
      setBusy(null);
    }
  }

  // Follow-up 5b: PATCH /conversations/:id — creator-only server-side (403 otherwise); an empty name
  // clears it back to the participant-derived title.
  async function handleRename() {
    if (busy) return;
    setError(null);
    setBusy('rename');
    try {
      await renameGroup(conv.id, name.trim());
    } catch {
      setError(ERROR_TEXT); // the typed value stays in the field, so the save is retryable
    } finally {
      setBusy(null);
    }
  }

  async function handleConfirm() {
    if (!confirm) return;
    setError(null);
    if (confirm.kind === 'kick') {
      const { userId } = confirm;
      setBusy(userId);
      try {
        await removeParticipant(conv.id, userId);
        setConfirm(null);
      } catch {
        setError(ERROR_TEXT);
        setConfirm(null);
      } finally {
        setBusy(null);
      }
    } else {
      setBusy('leave');
      try {
        await leaveGroup(conv.id);
        // On success the conversation is gone → the widget re-renders to the list; this unmounts.
      } catch {
        setError(ERROR_TEXT);
        setConfirm(null);
        setBusy(null);
      }
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 'min(460px, 60dvh)' }}>
      {/* Panel header — back to the conversation */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '10px 13px', borderBottom: '1px solid var(--line)', background: 'var(--surface2)' }}>
        <button
          type="button"
          onClick={onBack}
          aria-label="Retour à la conversation"
          className="msg-tap"
          style={{ cursor: 'pointer', border: 'none', background: 'none', color: 'var(--muted2)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 0, minWidth: 28, minHeight: 32 }}
        >
          <ChevronLeftIcon size={16} />
        </button>
        <span aria-hidden="true" style={{ ...dotAvatar(32, null), border: '2px solid var(--ink)', boxSizing: 'border-box' }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <b style={{ fontSize: 13, color: 'var(--ink)', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{conv.name}</b>
          <div style={{ fontSize: 11, color: 'var(--muted2)' }}>{conv.participants.length} membres</div>
        </div>
      </div>

      <div style={{ flex: 1, overflow: 'auto', background: 'var(--surface)' }}>
        {error && (
          <p role="alert" style={{ fontSize: 12, fontWeight: 700, color: 'var(--red-text)', margin: 0, padding: '10px 13px' }}>
            {error}
          </p>
        )}

        {/* Nom du groupe — creator only (follow-up 5b: the name is optional at creation). */}
        {isCreator && (
          <div style={{ padding: '12px 13px', borderBottom: '1px solid var(--line)' }}>
            <label htmlFor="group-rename" style={label}>
              Nom du groupe
            </label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <input
                id="group-rename"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={GROUP_NAME_MAX_LENGTH}
                placeholder={conv.name}
                className="ep-input"
                style={{ flex: '1 1 140px', width: 'auto', minWidth: 0, fontSize: 12 }}
              />
              <button
                type="button"
                onClick={() => void handleRename()}
                disabled={busy === 'rename' || name.trim() === (conv.customName ?? '')}
                className="ep-btn-compact ep-btn-compact--primary msg-tap"
                style={{ flex: 'none' }}
              >
                {busy === 'rename' ? 'Enregistrement…' : 'Enregistrer'}
              </button>
            </div>
            <p style={{ margin: '6px 0 0', fontSize: 11, color: 'var(--muted2)', lineHeight: 1.45 }}>
              Laissez vide pour utiliser les noms des membres.
            </p>
          </div>
        )}

        {/* Ajouter — creator only. MC-13: reachable-user search, direct add on pick. */}
        {isCreator && (
          <div style={{ padding: '12px 13px', borderBottom: '1px solid var(--line)' }}>
            <div style={label}>Ajouter un membre</div>
            <ReachableUserSearch label="Ajouter un membre" excludeIds={memberIds} onPick={(u) => void handlePick(u)} />
            {busy === 'add' && (
              <p role="status" style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', margin: '8px 0 0' }}>
                Ajout…
              </p>
            )}
          </div>
        )}

        {/* Member rows */}
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {conv.participants.map((p) => {
            const canKick = isCreator && p.userId !== conv.createdBy;
            const kicking = busy === p.userId;
            return (
              <li
                key={p.userId}
                style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '8px 13px', borderBottom: '1px solid var(--line)', minHeight: 44 }}
              >
                <Link
                  href={`/${p.slug}`}
                  aria-label={`Voir le profil de ${p.name}`}
                  style={{ display: 'flex', alignItems: 'center', gap: 9, flex: 1, minWidth: 0, textDecoration: 'none', color: 'var(--ink)' }}
                >
                  <span aria-hidden="true" style={dotAvatar(30, p.avatarUrl)} />
                  <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {p.name}
                    {p.userId === conv.createdBy && (
                      <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--muted2)', marginLeft: 6 }}>a créé le groupe</span>
                    )}
                  </span>
                </Link>
                {canKick && (
                  <button
                    type="button"
                    onClick={() => setConfirm({ kind: 'kick', userId: p.userId, name: p.name })}
                    disabled={kicking}
                    aria-label={`Retirer ${p.name} du groupe`}
                    className="ep-btn-danger-outline msg-tap"
                    style={{ fontSize: 11, padding: '6px 10px', whiteSpace: 'nowrap' }}
                  >
                    {kicking ? 'Retrait…' : 'Retirer'}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </div>

      {/* Quitter le groupe — every member */}
      <div style={{ padding: '10px 13px', borderTop: '1px solid var(--line)', background: 'var(--surface2)' }}>
        <button
          type="button"
          onClick={() => setConfirm({ kind: 'leave' })}
          disabled={busy === 'leave'}
          className="ep-btn-danger-outline msg-tap"
          style={{ width: '100%', fontSize: 12, padding: 9 }}
        >
          {busy === 'leave' ? 'Départ…' : 'Quitter le groupe'}
        </button>
      </div>

      {confirm?.kind === 'kick' && (
        <ConfirmDialog
          titleId="mc12-kick-title"
          title="Retirer ce membre"
          body={`Retirer ${confirm.name} du groupe ?`}
          confirmLabel={busy === confirm.userId ? 'Retrait…' : 'Retirer'}
          busy={busy === confirm.userId}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void handleConfirm()}
        />
      )}
      {confirm?.kind === 'leave' && (
        <ConfirmDialog
          titleId="mc12-leave-title"
          title="Quitter le groupe"
          body={`Quitter le groupe ${conv.name} ?`}
          confirmLabel={busy === 'leave' ? 'Départ…' : 'Quitter'}
          busy={busy === 'leave'}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void handleConfirm()}
        />
      )}
    </div>
  );
}
