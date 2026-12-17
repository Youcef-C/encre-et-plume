'use client';

// P22 — « Contacter le groupe », drawn under the Espace éditeur screen. Same wiring as the /trouver
// ContactModal: POST /conversations (the server applies each member's dmPolicy and the block rules),
// the first message through POST /conversations/:id/messages, then the thread opens in the widget.
// « Écrire aux N membres à la fois » = one group conversation named after the work; unchecked = one DM
// per member. A refusal shows inline in the server's neutral copy; a retry skips who already got it.
// Task 32: the talent radar writes to one talent, with no work: the title reads « Contacter » (one person is no group).
import { useEffect, useRef, useState } from 'react';
import { MESSAGE_MAX_LENGTH, type WorkCreatorDto } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useMessaging } from '../../lib/messaging';
import { useSession } from '../../lib/session';
import { useReadOnly } from '../../lib/viewAs';
import { useScrollLock } from '../../lib/useScrollLock';
import OnBrandCheckbox from '../form/OnBrandCheckbox';
import { XIcon } from '../icons';
import Parts from '../Parts';
import {
  bodyStyle,
  errText,
  focusTrap,
  footerBtn,
  footerStyle,
  overlayStyle,
  panelStyle,
  sectionLabel,
} from '../appels/modalShell';
import './espace-editeur.css'; // `.ed-tap`: the modal also opens from the work page « Éditeur » card (Task 24)

const joinNames = (names: string[]) =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} et ${names[names.length - 1]}`;

export default function EditorContactModal({
  workTitle,
  members,
  onClose,
}: {
  /** The work the message is about; none from the talent radar (Task 32). */
  workTitle?: string;
  /** The work's credited people (or the one talent), the viewer already removed. */
  members: WorkCreatorDto[];
  onClose: () => void;
}) {
  useScrollLock();
  const dialogRef = useRef<HTMLDivElement>(null);
  const sentTo = useRef(new Set<string>());
  const { account } = useSession();
  const { lock } = useReadOnly(); // « Voir en tant que »
  const { addConversation, openConversation } = useMessaging();
  const [subject, setSubject] = useState(account ? `Proposition de rencontre, ${account.displayName}` : '');
  const [message, setMessage] = useState('');
  const [together, setTogether] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  async function send() {
    if (pending || !message.trim()) return;
    const body = [subject.trim(), message.trim()].filter(Boolean).join('\n\n').slice(0, MESSAGE_MAX_LENGTH);
    setPending(true);
    setError(null);
    try {
      let last: string | null = null;
      if (together && members.length > 1) {
        const conv = await api.createConversation({ name: workTitle, participantIds: members.map((m) => m.id) });
        await api.sendMessage(conv.id, { body });
        addConversation(conv);
        last = conv.id;
      } else {
        for (const m of members) {
          if (sentTo.current.has(m.id)) continue;
          const conv = await api.createConversation({ participantId: m.id });
          await api.sendMessage(conv.id, { body });
          addConversation(conv);
          sentTo.current.add(m.id);
          last = conv.id;
        }
      }
      if (last) openConversation(last);
      onClose();
    } catch (e) {
      setError(apiErrorMessage(e));
      setPending(false);
    }
  }

  return (
    <div onClick={onClose} style={overlayStyle}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="editor-contact-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            onClose();
            return;
          }
          focusTrap(e, dialogRef);
        }}
        style={panelStyle(360)}
      >
        <div style={{ flex: 'none', padding: '12px 15px', borderBottom: '2px solid var(--ink)', display: 'flex', alignItems: 'center' }}>
          <h2
            id="editor-contact-title"
            style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 15, textTransform: 'uppercase', margin: 0 }}
          >
            {members.length > 1 ? 'Contacter le groupe' : 'Contacter'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="ed-tap"
            style={{
              marginLeft: 'auto',
              background: 'none',
              border: 'none',
              color: 'var(--muted2)',
              cursor: 'pointer',
              padding: 4,
              minWidth: 28,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <XIcon size={14} />
          </button>
        </div>

        <div style={{ ...bodyStyle, padding: 15 }}>
          <div style={{ fontSize: 12, color: 'var(--muted2)' }}>
            <Parts lead items={[workTitle, joinNames(members.map((m) => m.name))]} />
          </div>
          <label htmlFor="editor-contact-subject" style={sectionLabel}>
            Objet
          </label>
          <input
            id="editor-contact-subject"
            className="ep-input"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            maxLength={120}
            style={{ padding: '10px 12px' }}
          />
          <label htmlFor="editor-contact-message" style={sectionLabel}>
            Message
          </label>
          <textarea
            id="editor-contact-message"
            className="ep-input"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            maxLength={MESSAGE_MAX_LENGTH - 200}
            placeholder="Présentez la maison et ce que vous proposez…"
            style={{ fontSize: 12, lineHeight: 1.45, minHeight: 74, resize: 'vertical', padding: 10 }}
          />
          {members.length > 1 && (
            <div style={{ fontSize: 12 }}>
              <OnBrandCheckbox
                label={members.length === 2 ? 'Écrire aux deux membres à la fois' : `Écrire aux ${members.length} membres à la fois`}
                checked={together}
                onChange={(e) => setTogether(e.target.checked)}
              />
            </div>
          )}
          {error && (
            <p role="alert" style={{ ...errText, margin: 0 }}>
              {error}
            </p>
          )}
        </div>

        <div style={{ ...footerStyle, padding: '12px 15px' }}>
          <button type="button" onClick={onClose} className="ep-btn-secondary" style={footerBtn}>
            Annuler
          </button>
          <button
            type="button"
            onClick={() => void send()}
            disabled={pending || !message.trim()}
            {...lock}
            className="ep-btn-primary"
            style={footerBtn}
          >
            {pending ? 'Envoi…' : 'Envoyer'}
          </button>
        </div>
      </div>
    </div>
  );
}
