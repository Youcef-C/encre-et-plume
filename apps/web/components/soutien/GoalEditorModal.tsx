'use client';

// MR-2 owner goal editor « Nouvel objectif » / « Modifier l'objectif » (title, description, monthly target
// in whole euros), in the same dialog shell as the tier editor. Checked here for the inline message and
// again by the API.
import { useEffect, useRef, useState } from 'react';
import type { FundingGoalDto, FundingGoalInput } from '@encre-et-plume/shared';
import { apiErrorMessage } from '../../lib/apiError';
import { useScrollLock } from '../../lib/useScrollLock';
import { ModalHeader, bodyStyle, errText, focusTrap, footerBtn, footerStyle, overlayStyle, panelStyle, sectionLabel } from '../appels/modalShell';

export default function GoalEditorModal({
  initial,
  onClose,
  onSave,
}: {
  initial: FundingGoalDto | null;
  onClose: () => void;
  onSave: (input: FundingGoalInput) => Promise<void>;
}) {
  useScrollLock();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [title, setTitle] = useState(initial?.title ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [target, setTarget] = useState(initial ? String(initial.targetCents / 100) : '');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => dialogRef.current?.focus(), []);

  async function save() {
    const euros = Number(target.trim().replace(',', '.'));
    if (!title.trim()) return setError("L'objectif doit avoir un titre.");
    if (!Number.isFinite(euros) || euros <= 0) return setError("L'objectif doit être supérieur à 0 €.");
    if (!Number.isInteger(euros)) return setError("L'objectif se fixe en euros entiers.");
    if (euros > 100_000) return setError("L'objectif ne peut pas dépasser 100 000 € par mois.");
    setError(null);
    setPending(true);
    try {
      await onSave({ title: title.trim(), description: description.trim(), targetCents: euros * 100 });
    } catch (e) {
      setError(apiErrorMessage(e));
      setPending(false);
    }
  }

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ep-goal-editor-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => (e.key === 'Escape' ? onClose() : focusTrap(e, dialogRef))}
        style={{ ...panelStyle(440), outline: 'none' }}
      >
        <ModalHeader id="ep-goal-editor-title" title={initial ? "Modifier l'objectif" : 'Nouvel objectif'} onClose={onClose} />
        <form
          id="ep-goal-editor"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          style={bodyStyle}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={sectionLabel}>Titre</span>
            <input className="ep-input" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} aria-invalid={error?.includes('titre') || undefined} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={sectionLabel}>Description</span>
            <textarea className="ep-input" rows={3} maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} style={{ resize: 'vertical', lineHeight: 1.5 }} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={sectionLabel}>Montant mensuel visé (€ par mois)</span>
            <input className="ep-input" inputMode="numeric" value={target} onChange={(e) => setTarget(e.target.value)} aria-invalid={error?.startsWith("L'objectif d") || undefined} style={{ maxWidth: 160 }} />
          </label>
          {error && (
            <p role="alert" style={errText}>
              {error}
            </p>
          )}
        </form>
        <div style={footerStyle}>
          <button type="button" onClick={onClose} className="ep-btn-secondary" style={footerBtn}>
            Annuler
          </button>
          <button type="submit" form="ep-goal-editor" disabled={pending} className="ep-btn-primary" style={footerBtn}>
            Enregistrer
          </button>
        </div>
      </div>
    </div>
  );
}
