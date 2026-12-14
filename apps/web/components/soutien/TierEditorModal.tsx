'use client';

// MR-1 owner tier editor « Nouveau palier » / « Modifier le palier » (the prototype's « Modifier palier »
// modal: NOM DU PALIER, PRIX (€ / mois), RÉCOMPENSES une par ligne, palier populaire), in the redesign's
// dialog shell. The price is typed in euros (« 25,50 » or « 25.50 ») and sent in cents; > 0 is checked
// here for the inline message and again by the API.
import { useEffect, useRef, useState } from 'react';
import type { SupportTierDto, SupportTierInput } from '@encre-et-plume/shared';
import { apiErrorMessage } from '../../lib/apiError';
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

const toEuros = (cents: number) => (cents / 100).toString().replace('.', ',');

export default function TierEditorModal({
  initial,
  onClose,
  onSave,
}: {
  initial: SupportTierDto | null;
  onClose: () => void;
  onSave: (input: SupportTierInput) => Promise<void>;
}) {
  useScrollLock();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [name, setName] = useState(initial?.name ?? '');
  const [price, setPrice] = useState(initial ? toEuros(initial.priceCents) : '');
  const [perks, setPerks] = useState((initial?.perks ?? []).join('\n'));
  const [popular, setPopular] = useState(initial?.popular ?? false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => dialogRef.current?.focus(), []);

  async function save() {
    const cents = Math.round(Number(price.replace(',', '.').trim()) * 100);
    if (!name.trim()) return setError('Le palier doit avoir un nom.');
    if (!Number.isFinite(cents) || cents <= 0) return setError('Le prix doit être supérieur à 0 €.');
    if (cents > 100_000) return setError('Le prix ne peut pas dépasser 1 000 € par mois.');
    setError(null);
    setPending(true);
    try {
      await onSave({
        name: name.trim(),
        priceCents: cents,
        perks: perks.split('\n').map((p) => p.trim()).filter(Boolean),
        popular,
      });
    } catch (e) {
      setError(apiErrorMessage(e));
      setPending(false);
    }
  }

  const title = initial ? 'Modifier le palier' : 'Nouveau palier';
  return (
    <div style={overlayStyle} onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ep-tier-editor-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => (e.key === 'Escape' ? onClose() : focusTrap(e, dialogRef))}
        style={{ ...panelStyle(440), outline: 'none' }}
      >
        <ModalHeader id="ep-tier-editor-title" title={title} onClose={onClose} />
        <form
          id="ep-tier-editor"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          style={bodyStyle}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={sectionLabel}>Nom du palier</span>
            <input className="ep-input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={sectionLabel}>Prix (€ par mois)</span>
            <input
              className="ep-input"
              inputMode="decimal"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              aria-invalid={error?.startsWith('Le prix') || undefined}
              style={{ maxWidth: 160 }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={sectionLabel}>Récompenses (une par ligne)</span>
            <textarea className="ep-input" rows={4} value={perks} onChange={(e) => setPerks(e.target.value)} style={{ resize: 'vertical', lineHeight: 1.5 }} />
          </label>
          <OnBrandCheckbox label="Palier populaire" checked={popular} onChange={(e) => setPopular(e.target.checked)} />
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
          <button type="submit" form="ep-tier-editor" disabled={pending} className="ep-btn-primary" style={footerBtn}>
            Enregistrer
          </button>
        </div>
      </div>
    </div>
  );
}
