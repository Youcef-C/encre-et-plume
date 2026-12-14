'use client';

// MC-9 FE-4 / MC-13 + contacts-DM follow-up 5b — "Nouvelle conversation": ONE on-brand modal behind
// the widget header's « Nouveau » button. Redesign P7 « Bouton Nouveau »: Destinataires (chips) →
// « Rechercher un contact… » + the candidate rows → Premier message → Annuler / Créer. Pick people with the shared reachable-user
// search (contacts first, never a native select); picked people show as removable chips.
//   · exactly 1 person  → a DM   (openDm → POST /conversations { participantId } — dmPolicy F-19 and
//                                 the block rules MC-10 are decided server-side, as everywhere else)
//   · 2 or more people  → a group (POST /conversations { participantIds }), with an OPTIONAL name
//                                 (settable later from "Gérer le groupe").
// Focus-trap/Esc as InviteModal. Deviations: the drawn « Conversation de groupe » checkbox is not a
// control here — 2+ people IS a group — so the hint says so, the optional group name stays, and the
// submit names what will happen (« Démarrer la conversation » / « Créer le groupe »).
import { useEffect, useRef, useState } from 'react';
import { useScrollLock } from '../../lib/useScrollLock';
import {
  GROUP_NAME_MAX_LENGTH,
  MESSAGE_MAX_LENGTH,
  type ReachableUser,
  type ConversationItem,
} from '@encre-et-plume/shared';
import { createConversation } from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useMessaging } from '../../lib/messaging';
import ReachableUserSearch from './ReachableUserSearch';
import { XIcon } from '../icons';
import { dotAvatar } from '../oeuvre/Sidebar';
import './messaging.css';
import Parts from '../Parts';

function focusTrap(e: React.KeyboardEvent, ref: React.RefObject<HTMLDivElement | null>) {
  if (e.key !== 'Tab' || !ref.current) return;
  const focusable = Array.from(
    ref.current.querySelectorAll<HTMLElement>(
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

const label: React.CSSProperties = {
  display: 'block',
  fontSize: 10,
  letterSpacing: '.14em',
  textTransform: 'uppercase',
  color: 'var(--muted2)',
  fontWeight: 700,
};
const hint: React.CSSProperties = { margin: 0, fontSize: 11, color: 'var(--muted2)', lineHeight: 1.45 };

export default function NewConversationModal({
  onClose,
  onCreated,
  onFirstMessage,
}: {
  onClose: () => void;
  onCreated: (conversation: ConversationItem) => void;
  /** « Premier message »: handed back once the conversation is open, for the widget to send. */
  onFirstMessage?: (body: string) => void;
}) {
  const { openDm } = useMessaging();
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [selected, setSelected] = useState<ReachableUser[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useScrollLock();
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = 'new-conversation-title';

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const isGroup = selected.length > 1;

  function addParticipant(u: ReachableUser) {
    setSelected((cur) => (cur.some((s) => s.id === u.id) ? cur : [...cur, u]));
  }
  function removeParticipant(id: string) {
    setSelected((cur) => cur.filter((s) => s.id !== id));
  }

  async function handleSubmit() {
    if (submitting) return;
    const first = selected[0];
    if (!first) {
      setError('Ajoutez au moins une personne.');
      return;
    }
    setError(null);
    setSubmitting(true);

    // 1 person → the shared DM path, so a refused dmPolicy / a block behaves exactly as it does from
    // /contacts, a profile or the salon roster: the server's French copy comes back and is shown here.
    if (!isGroup) {
      const refusal = await openDm(first.id);
      if (refusal) {
        setError(refusal);
        setSubmitting(false);
        return;
      }
      if (message.trim()) onFirstMessage?.(message.trim());
      onClose();
      return;
    }

    const trimmed = name.trim();
    try {
      const conv = await createConversation({
        ...(trimmed ? { name: trimmed } : {}), // the name is optional — settable later
        participantIds: selected.map((s) => s.id),
      });
      if (message.trim()) onFirstMessage?.(message.trim());
      onCreated(conv);
    } catch (err) {
      setError(apiErrorMessage(err));
      setSubmitting(false);
    }
  }

  const submitLabel = isGroup ? 'Créer le groupe' : 'Démarrer la conversation';

  return (
    <div
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 80, background: 'rgba(22,19,15,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
    >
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
        style={{ width: 360, maxWidth: '100%', maxHeight: 'calc(100dvh - 40px)', display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--ink)', borderRadius: 4, outline: 'none' }}
      >
        <div style={{ flex: 'none', display: 'flex', alignItems: 'center', padding: '11px 14px', borderBottom: '1px solid var(--line)' }}>
          <div id={titleId} style={{ fontFamily: 'var(--font-display)', fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase' }}>
            Nouvelle conversation
          </div>
          <button type="button" onClick={onClose} aria-label="Fermer" className="msg-tap" style={{ marginLeft: 'auto', background: 'none', border: 'none', color: 'var(--muted2)', cursor: 'pointer', padding: 0, minWidth: 24, minHeight: 24, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
            <XIcon size={14} />
          </button>
        </div>

        <div style={{ flex: '1 1 auto', overflowY: 'auto', padding: '13px 14px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={label}>Destinataires</div>
          {selected.length > 0 && (
            <ul aria-label="Personnes sélectionnées" style={{ display: 'flex', flexWrap: 'wrap', gap: 7, listStyle: 'none', margin: 0, padding: 0 }}>
              {selected.map((s) => (
                <li
                  key={s.id}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 700, border: '1px solid var(--ink)', borderRadius: 4, padding: '4px 4px 4px 9px' }}
                >
                  <span aria-hidden="true" style={dotAvatar(18, s.avatarUrl)} />
                  {s.name}
                  <button
                    type="button"
                    onClick={() => removeParticipant(s.id)}
                    aria-label={`Retirer ${s.name}`}
                    className="msg-tap"
                    style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: 22, minHeight: 22, border: 'none', background: 'none', color: 'var(--muted2)', cursor: 'pointer', padding: 0, fontFamily: 'inherit' }}
                  >
                    <XIcon size={12} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <ReachableUserSearch
            label="Ajouter une personne"
            placeholder="Rechercher un contact…"
            excludeIds={selected.map((s) => s.id)}
            onPick={addParticipant}
          />
          <p style={hint}>
            {isGroup
              ? <Parts items={['Conversation de groupe', `${selected.length} personnes`]} />
              : 'Une personne\u00a0: conversation privée. Plusieurs\u00a0: un groupe.'}
          </p>

          {/* The name only exists for a group, and even there it is optional (follow-up 5b). */}
          {isGroup && (
            <div>
              <label htmlFor="group-name" style={{ ...label, marginBottom: 6 }}>
                Nom du groupe (facultatif)
              </label>
              <input
                id="group-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={GROUP_NAME_MAX_LENGTH}
                placeholder="Projet : …"
                className="ep-input"
                style={{ fontSize: 12 }}
              />
              <p style={{ ...hint, marginTop: 6 }}>Sans nom, le groupe prend celui de ses membres. Vous pourrez le renommer plus tard.</p>
            </div>
          )}

          <div>
            <label htmlFor="first-message" style={{ ...label, marginBottom: 6 }}>
              Premier message
            </label>
            <textarea
              id="first-message"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              maxLength={MESSAGE_MAX_LENGTH}
              placeholder="Écrivez votre message…"
              className="ep-input"
              style={{ fontSize: 12, lineHeight: 1.45, minHeight: 56, resize: 'vertical', display: 'block' }}
            />
          </div>

          {error && (
            <p role="alert" style={{ fontSize: 12, color: 'var(--red-text)', fontWeight: 700, margin: 0 }}>
              {error}
            </p>
          )}
        </div>

        <div style={{ flex: 'none', display: 'flex', gap: 7, padding: '11px 14px', borderTop: '1px solid var(--line)', background: 'var(--surface2)' }}>
          <button type="button" onClick={onClose} className="ep-btn-secondary msg-tap" style={{ flex: 1, fontSize: 12, padding: 9 }}>
            Annuler
          </button>
          <button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={submitting}
            className="ep-btn-primary msg-tap"
            style={{ flex: 1, fontSize: 12, padding: 9 }}
          >
            {submitting ? 'Un instant…' : submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
