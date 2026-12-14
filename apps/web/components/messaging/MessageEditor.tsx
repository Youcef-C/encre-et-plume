'use client';

// MC-15 — the bubble becomes editable IN PLACE. Shared by the widget and the project Discussion; the
// salon never mounts it (its server refuses PATCH on a salon message, 403).
//
// A failed edit restores the previous body and shows the server's own French message (F6): the user
// never loses what they typed to a silent failure, and never sees an English transport error.
import { useEffect, useRef, useState } from 'react';
import { MESSAGE_MAX_LENGTH } from '@encre-et-plume/shared';

export default function MessageEditor({
  initialValue,
  hasAttachment = false,
  onSave,
  onCancel,
}: {
  initialValue: string;
  /** Same rule as a send: an empty body is fine ONLY when the message still carries an attachment. */
  hasAttachment?: boolean;
  onSave: (text: string) => Promise<void> | void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initialValue);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.setSelectionRange(initialValue.length, initialValue.length);
  }, [initialValue]);

  const canSave = (value.trim().length > 0 || hasAttachment) && !busy;

  async function save() {
    if (!canSave) return;
    setBusy(true);
    setError(null);
    try {
      await onSave(value.trim());
    } catch (e) {
      const raw = (e as { message?: string } | null)?.message;
      // Only French server copy reaches the alert; a transport TypeError ("Failed to fetch") never does.
      setError(raw && /^[^A-Za-z]*[A-ZÀ-Ü]/.test(raw) ? raw : 'La modification a échoué.');
      setValue(initialValue); // the previous body comes back — the edit is abandoned, not half-applied
      setBusy(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0, alignSelf: 'stretch' }}>
      <textarea
        ref={ref}
        value={value}
        aria-label="Modifier le message"
        maxLength={MESSAGE_MAX_LENGTH}
        rows={2}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onCancel();
          }
          // Enter saves, Shift+Enter keeps a line break — the composer idiom of every surface.
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void save();
          }
        }}
        className="ep-input"
        style={{ lineHeight: 1.45, resize: 'vertical', minWidth: 0 }}
      />
      {error && (
        <span role="alert" style={{ fontSize: 11, fontWeight: 700, color: 'var(--red-text)' }}>
          {error}
        </span>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={() => void save()}
          disabled={!canSave}
          className="ep-btn-compact ep-btn-compact--primary msg-tap"
        >
          {busy ? 'Enregistrement…' : 'Enregistrer'}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="ep-btn-compact ep-btn-compact--secondary msg-tap"
        >
          Annuler
        </button>
      </div>
    </div>
  );
}
