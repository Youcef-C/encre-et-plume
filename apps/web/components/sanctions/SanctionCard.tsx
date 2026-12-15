'use client';

// AD-13: one sanction as its owner sees it: level, motif, duration, then the appeal (once per sanction) or its
// state, and « J'ai compris » for a warning. Used by /sanctions (a session) and by the signed e-mail link (no session).
import { useState } from 'react';
import { APPEAL_MESSAGE_MAX, APPEAL_STATUS_LABEL, type AppealDto, type SanctionDto } from '@encre-et-plume/shared';
import { fmtDateTime, levelWithDuration, sanctionHeadline } from '../../lib/sanctions';
import Spinner from '../Spinner';

export interface SanctionCardProps {
  s: SanctionDto;
  /** Files the appeal; the page then reloads the sanction. */
  onAppeal: (message: string) => Promise<AppealDto>;
  /** Warnings only (needs a session). */
  onAcknowledge?: () => Promise<void>;
  onChanged: () => void;
}

export default function SanctionCard({ s, onAppeal, onAcknowledge, onChanged }: SanctionCardProps) {
  const [writing, setWriting] = useState(false);
  const [message, setMessage] = useState('');
  const [needMessage, setNeedMessage] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canAppeal = !s.appeal && s.active;

  const run = async (fn: () => Promise<unknown>, fallback: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
      setWriting(false);
      onChanged();
    } catch (err) {
      setError((err as { message?: string }).message ?? fallback);
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="ep-card" style={{ padding: 17 }} aria-labelledby={`sanction-${s.id}`}>
      <h2 id={`sanction-${s.id}`} style={{ margin: '0 0 6px', fontSize: 18 }}>
        {sanctionHeadline(s)}
      </h2>
      <dl style={{ margin: '0 0 12px', fontSize: 14, display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '4px 12px' }}>
        <dt style={{ color: 'var(--muted)' }}>Niveau</dt>
        <dd style={{ margin: 0, fontWeight: 700 }}>{levelWithDuration(s.level, s.startsAt, s.endsAt)}</dd>
        <dt style={{ color: 'var(--muted)' }}>Motif</dt>
        <dd style={{ margin: 0, overflowWrap: 'anywhere' }}>{s.reason}</dd>
        <dt style={{ color: 'var(--muted)' }}>Depuis le</dt>
        <dd style={{ margin: 0 }}>{fmtDateTime(s.startsAt)}</dd>
        {s.liftedAt && (
          <>
            <dt style={{ color: 'var(--muted)' }}>Levée le</dt>
            <dd style={{ margin: 0, overflowWrap: 'anywhere' }}>
              {fmtDateTime(s.liftedAt)}
              {s.liftReason ? `. ${s.liftReason}` : ''}
            </dd>
          </>
        )}
      </dl>

      {s.level === 'warning' && !s.acknowledgedAt && onAcknowledge && (
        <button type="button" className="ep-btn-dark" disabled={busy} onClick={() => void run(onAcknowledge, "L'enregistrement a échoué.")} style={{ minHeight: 44, padding: '0 16px', marginRight: 10 }}>
          J&apos;ai compris
        </button>
      )}

      {s.appeal ? (
        <div role="status" style={{ borderTop: '1px solid var(--line)', paddingTop: 10, fontSize: 14 }}>
          <p style={{ margin: '0 0 4px', fontWeight: 700 }}>
            {s.appeal.status === 'pending' ? "Appel envoyé, en cours d'examen." : `Appel examiné : ${APPEAL_STATUS_LABEL[s.appeal.status]}.`}
          </p>
          <p style={{ margin: '0 0 4px', color: 'var(--muted)', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>Votre message : {s.appeal.message}</p>
          {s.appeal.decisionNote && <p style={{ margin: 0, overflowWrap: 'anywhere' }}>Réponse de l&apos;équipe : {s.appeal.decisionNote}</p>}
        </div>
      ) : writing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!message.trim()) return setNeedMessage(true);
            setNeedMessage(false);
            void run(() => onAppeal(message.trim()), "L'envoi a échoué.");
          }}
          style={{ borderTop: '1px solid var(--line)', paddingTop: 10 }}
        >
          <label htmlFor={`appeal-${s.id}`} style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
            Votre message
          </label>
          <textarea id={`appeal-${s.id}`} className="ep-input" rows={5} maxLength={APPEAL_MESSAGE_MAX} value={message} aria-invalid={needMessage} aria-describedby={`appeal-help-${s.id}`} onChange={(e) => setMessage(e.target.value)} style={{ width: '100%', resize: 'vertical' }} />
          <p id={`appeal-help-${s.id}`} style={{ fontSize: 12, color: 'var(--muted)', margin: '4px 0 8px' }}>
            Un seul appel par sanction, et la décision est définitive. {message.length} sur {APPEAL_MESSAGE_MAX} caractères.
          </p>
          {needMessage && (
            <p role="alert" style={{ color: 'var(--red-text)', fontSize: 13, margin: '0 0 8px' }}>
              Écrivez votre message.
            </p>
          )}
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button type="button" className="ep-btn-secondary" disabled={busy} onClick={() => setWriting(false)} style={{ minHeight: 44, padding: '0 16px' }}>
              Annuler
            </button>
            <button type="submit" className="ep-btn-primary" disabled={busy} style={{ minHeight: 44, padding: '0 16px' }}>
              {busy ? (
                <>
                  <Spinner /> Envoi en cours
                </>
              ) : (
                "Envoyer l'appel"
              )}
            </button>
          </div>
        </form>
      ) : (
        canAppeal && (
          <button type="button" className="ep-btn-primary" onClick={() => setWriting(true)} style={{ minHeight: 44, padding: '0 16px' }}>
            Faire appel
          </button>
        )
      )}
      {error && (
        <p role="alert" style={{ color: 'var(--red-text)', fontSize: 13, margin: '8px 0 0' }}>
          {error}
        </p>
      )}
    </article>
  );
}
