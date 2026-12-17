'use client';

import { XIcon } from './icons';

// F-20 (round 1b) — shared removable chip used by ProfileTags ("Genres & affinités"), the profile's
// "Recherche active" genre picker and the Studio fiche — no toggle state, just add/remove.
// Redesign: the flat grey chip (« port », « drame » in 5C) — `--chip` fill, ink text, 12px bold.
// `primary` = the red chip of a « le 1ᵉʳ = genre principal » list (P16 Créer un projet).
// Without `onRemove` it is a read-only chip (Task 33: the radar's « Votre ligne éditoriale » band).
type Props = { label: string; onRemove?: () => void; primary?: boolean };

export default function GenreChip({ label, onRemove, primary }: Props) {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        background: primary ? 'var(--red)' : 'var(--chip)',
        color: primary ? '#fff' : 'var(--ink)',
        borderRadius: 4,
        padding: onRemove ? '3px 4px 3px 10px' : '3px 10px',
        minHeight: 30, // the removable chip's height (its 24px remove button), so both read alike
        fontSize: 12,
        fontWeight: 700,
      }}
    >
      {label}
      {onRemove && <button
        type="button"
        aria-label={`Retirer ${label}`}
        onClick={onRemove}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'transparent',
          border: 'none',
          color: primary ? '#fff' : 'var(--muted)',
          cursor: 'pointer',
          padding: 4,
          minWidth: 24,
          minHeight: 24,
        }}
      >
        <XIcon size={12} />
      </button>}
    </span>
  );
}
