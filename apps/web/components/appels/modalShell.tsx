// P4/P5 — the redesign's dialog shell, shared by the /appels modals (voir / candidater / poster) and
// the /trouver "Contacter" dialog: surface panel with a 1px ink border, an Anton 11px tracked title
// row with a ✕ (XIcon), a 12px-gap body and a surface2 footer of equal-width buttons. One copy of the
// focus trap instead of one per modal.
import type { CSSProperties, KeyboardEvent, ReactNode, RefObject } from 'react';
import { XIcon } from '../icons';
import './appels.css';

export function focusTrap(e: KeyboardEvent, dialogRef: RefObject<HTMLDivElement | null>) {
  if (e.key !== 'Tab' || !dialogRef.current) return;
  const focusable = Array.from(
    dialogRef.current.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  );
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (e.shiftKey) {
    // Focus parked on the dialog itself (after a failed send disabled the button) counts as the start.
    if (document.activeElement === first || document.activeElement === dialogRef.current) {
      e.preventDefault();
      last.focus();
    }
  } else if (document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

// Scrim stays dark in both themes (it dims the page, it is not a palette surface).
export const overlayStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 70,
  background: 'rgba(22,19,15,.55)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 16,
};

export function panelStyle(width: number): CSSProperties {
  return {
    width,
    maxWidth: '100%',
    maxHeight: 'calc(100dvh - 32px)',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    background: 'var(--surface)',
    border: '1px solid var(--ink)',
    borderRadius: 4,
  };
}

export function ModalHeader({
  id,
  title,
  onClose,
  closeLabel = 'Fermer',
}: {
  id: string;
  title: ReactNode;
  onClose: () => void;
  closeLabel?: string;
}) {
  return (
    <div
      style={{
        flex: 'none',
        padding: '11px 14px',
        borderBottom: '1px solid var(--line)',
        display: 'flex',
        alignItems: 'center',
        gap: 10,
      }}
    >
      <h2
        id={id}
        style={{
          fontFamily: 'var(--font-display)',
          fontWeight: 400,
          fontSize: 11,
          letterSpacing: '.14em',
          textTransform: 'uppercase',
          lineHeight: 1.3,
          margin: 0,
          minWidth: 0,
        }}
      >
        {title}
      </h2>
      <button
        type="button"
        onClick={onClose}
        aria-label={closeLabel}
        className="ap-tap"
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
          flex: 'none',
        }}
      >
        <XIcon size={14} />
      </button>
    </div>
  );
}

export const bodyStyle: CSSProperties = {
  flex: '1 1 auto',
  overflowY: 'auto',
  padding: '13px 14px',
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
};

export const footerStyle: CSSProperties = {
  flex: 'none',
  padding: '11px 14px',
  borderTop: '1px solid var(--line)',
  background: 'var(--surface2)',
  display: 'flex',
  gap: 7,
  flexWrap: 'wrap',
};

// Layout only — the color comes from the .ep-btn-* intent class at the call site.
export const footerBtn: CSSProperties = {
  flex: '1 1 0',
  fontSize: 12,
  padding: 9,
  minHeight: 36,
  textAlign: 'center',
};

// The redesign's 10px tracked uppercase field label. Muted, not the drawn muted2: 10px muted2 on
// white is ~3.9:1, under AA — the F3-4 contrast fix stands.
export const sectionLabel: CSSProperties = {
  display: 'block',
  fontSize: 10,
  letterSpacing: '.14em',
  textTransform: 'uppercase',
  color: 'var(--muted)',
  fontWeight: 700,
  margin: 0,
};

// Selectable 12px chip (role / format toggles): red when on, 1px line outline when off.
export function toggleChip(active: boolean): CSSProperties {
  return {
    fontSize: 12,
    fontWeight: 700,
    fontFamily: 'inherit',
    borderRadius: 4,
    padding: '6px 11px',
    cursor: 'pointer',
    border: active ? '1px solid var(--red)' : '1px solid var(--line)',
    background: active ? 'var(--red)' : 'transparent',
    color: active ? '#fff' : 'var(--ink)',
  };
}

export const errText: CSSProperties = {
  fontSize: 12,
  color: 'var(--red-text)',
  fontWeight: 700,
  margin: '6px 0 0',
};
