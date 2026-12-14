'use client';

// P4 — "Contacter <nom>" dialog, drawn under the redesign's partner grid. Real wiring: POST
// /conversations get-or-creates the DM (the server applies the recipient's dmPolicy and the block
// rules), the first message goes through POST /conversations/:id/messages, then the thread opens in
// the messaging widget. A server refusal shows inline, in the server's neutral French copy.
import { useEffect, useRef, useState } from 'react';
import { MESSAGE_MAX_LENGTH } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useMessaging } from '../../lib/messaging';
import { useSession } from '../../lib/session';
import { useScrollLock } from '../../lib/useScrollLock';
import OnBrandCheckbox from '../form/OnBrandCheckbox';
import {
  ModalHeader,
  bodyStyle,
  errText,
  focusTrap,
  footerBtn,
  footerStyle,
  overlayStyle,
  panelStyle,
  sectionLabel,
} from '../appels/modalShell';

export default function ContactModal({
  userId,
  name,
  onClose,
}: {
  userId: string;
  name: string;
  onClose: () => void;
}) {
  useScrollLock();
  const dialogRef = useRef<HTMLDivElement>(null);
  const { account } = useSession();
  const { addConversation, openConversation } = useMessaging();
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [withPortfolio, setWithPortfolio] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstName = name.split(' ')[0];

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  async function send() {
    if (pending || !message.trim()) return;
    // ponytail: "Joindre mon portfolio" appends a link to the sender's profile (its default tab is
    // the portfolio) — a real attachment of planches would need a message-attachment picker.
    const portfolio = withPortfolio && account ? `\n\nMon portfolio : ${window.location.origin}/${account.slug}` : '';
    const body = [subject.trim(), message.trim()].filter(Boolean).join('\n\n') + portfolio;
    setPending(true);
    setError(null);
    try {
      const conv = await api.createConversation({ participantId: userId });
      await api.sendMessage(conv.id, { body: body.slice(0, MESSAGE_MAX_LENGTH) });
      addConversation(conv);
      openConversation(conv.id);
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
        aria-labelledby="contact-partner-title"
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
        <ModalHeader id="contact-partner-title" title={`Contacter ${name}`} onClose={onClose} />

        <div style={bodyStyle}>
          <label htmlFor="contact-partner-subject" style={sectionLabel}>
            Objet
          </label>
          <input
            id="contact-partner-subject"
            className="ep-input"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            maxLength={120}
            placeholder="Collaboration sur une série seinen"
            style={{ fontSize: 12 }}
          />
          <label htmlFor="contact-partner-message" style={sectionLabel}>
            Message
          </label>
          <textarea
            id="contact-partner-message"
            className="ep-input"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            maxLength={MESSAGE_MAX_LENGTH - 200}
            placeholder="Dites qui vous êtes, sur quoi vous travaillez et ce que vous cherchez…"
            style={{ fontSize: 12, lineHeight: 1.45, minHeight: 74, resize: 'vertical', padding: 10 }}
          />
          <div style={{ fontSize: 12 }}>
            <OnBrandCheckbox
              label="Joindre mon portfolio"
              checked={withPortfolio}
              onChange={(e) => setWithPortfolio(e.target.checked)}
            />
          </div>
          <div style={{ fontSize: 11, color: 'var(--muted2)', lineHeight: 1.45 }}>
            Le message ouvre une conversation. {firstName} peut y répondre ou vous bloquer sans que vous le sachiez.
          </div>
          {error && (
            <p role="alert" style={{ ...errText, margin: 0 }}>
              {error}
            </p>
          )}
        </div>

        <div style={footerStyle}>
          <button type="button" onClick={onClose} className="ep-btn-secondary" style={footerBtn}>
            Annuler
          </button>
          <button
            type="button"
            onClick={() => void send()}
            disabled={pending || !message.trim()}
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
