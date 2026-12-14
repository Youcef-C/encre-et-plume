'use client';

// MR-3 « Soutien libre »: the drawn option card (ŒUVRE « Bouton Soutenir »: « Soutien libre », « Une fois,
// du montant que vous voulez. ») and the two fields the redesign does not draw but a one-off payment needs
// (recorded deviation): the amount, in whole euros like the tiers, and an optional message to the creator.
// Shared by the chooser and the support page; the API checks the same bounds again.
import { useId } from 'react';
import { DONATION_MAX_CENTS, DONATION_MESSAGE_MAX, DONATION_MIN_CENTS } from '@encre-et-plume/shared';
import { sectionLabel } from '../appels/modalShell';
import { chosenStyle } from './TierCard';

/** The amount typed in euros → cents, or the French reason it is refused. */
export function parseDonation(text: string): { cents: number } | { error: string } {
  const trimmed = text.trim();
  const euros = Number(trimmed.replace(',', '.'));
  if (!trimmed || !Number.isFinite(euros)) return { error: 'Indiquez un montant en euros.' };
  if (euros < DONATION_MIN_CENTS / 100) return { error: 'Le don minimum est de 1 €.' };
  if (!Number.isInteger(euros)) return { error: 'Le don se fait en euros entiers.' };
  if (euros > DONATION_MAX_CENTS / 100) return { error: 'Le don ne peut pas dépasser 500 €.' };
  return { cents: euros * 100 };
}

export function LibreOption({ selected, onSelect }: { selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      aria-label="Soutien libre, une fois, du montant que vous voulez"
      style={{
        ...chosenStyle(selected),
        padding: 11,
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        textAlign: 'left',
        width: '100%',
        minHeight: 44,
        cursor: 'pointer',
        font: 'inherit',
        color: 'inherit',
      }}
    >
      <b style={{ fontSize: 13, color: selected ? 'var(--red-text)' : 'var(--ink)' }}>Soutien libre</b>
      <span style={{ fontSize: 11, color: 'var(--muted)', lineHeight: 1.45 }}>Une fois, du montant que vous voulez.</span>
    </button>
  );
}

export function DonationFields({
  amount,
  message,
  onAmount,
  onMessage,
  invalid,
}: {
  amount: string;
  message: string;
  onAmount: (v: string) => void;
  onMessage: (v: string) => void;
  /** The AMOUNT was refused (not a payment error): the field says so to assistive tech. */
  invalid?: boolean;
}) {
  const boundsId = useId();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={sectionLabel}>Montant en euros</span>
          <input
            className="ep-input"
            inputMode="numeric"
            autoComplete="off"
            value={amount}
            onChange={(e) => onAmount(e.target.value)}
            aria-invalid={invalid || undefined}
            aria-describedby={boundsId}
            style={{ maxWidth: 160 }}
          />
        </label>
        <span id={boundsId} style={{ fontSize: 11, color: 'var(--muted)' }}>
          De 1 à 500 €, en euros entiers.
        </span>
      </div>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span style={sectionLabel}>Message (facultatif)</span>
        <textarea
          className="ep-input"
          rows={3}
          maxLength={DONATION_MESSAGE_MAX}
          value={message}
          onChange={(e) => onMessage(e.target.value)}
          style={{ resize: 'vertical', lineHeight: 1.5 }}
        />
      </label>
    </div>
  );
}
