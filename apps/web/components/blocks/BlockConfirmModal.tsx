'use client';

// MC-10 — shared "Bloquer {name} ?" confirmation modal, opened from the block surfaces (profile
// overflow, DM thread header, contact row, Comptoir roster). Focus-trapped dialog with the story's
// verbatim effects copy. Modal mechanics copied from InviteModal (the codebase's canonical modal).
// Look: the redesign's small confirm (P13 « Menu ⋯ › Bloquer »): tracked Anton title + ✕, muted body,
// surface2 footer with two equal buttons. The story's own effects copy is kept over the redesign's
// wording (it states what the block actually does).
import { useEffect, useRef, useState } from 'react';
import { useScrollLock } from '../../lib/useScrollLock';
import type { ApiError } from '@encre-et-plume/shared';
import { createBlock } from '../../lib/api';
import { XIcon } from '../icons';

// Same focus-trap pattern as InviteModal / SupprimerCompteModal.
function focusTrap(e: React.KeyboardEvent, dialogRef: React.RefObject<HTMLDivElement | null>) {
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
    if (document.activeElement === first) {
      e.preventDefault();
      last.focus();
    }
  } else if (document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

const footerBtn: React.CSSProperties = { flex: 1, fontSize: 12, padding: 9, minHeight: 40 };

export default function BlockConfirmModal({
  user,
  onClose,
  onBlocked,
}: {
  user: { userId: string; name: string };
  onClose: () => void;
  onBlocked: () => void;
}) {
  useScrollLock();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = 'block-modal-title';
  const errorId = 'block-modal-error';

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      onClose();
      return;
    }
    focusTrap(e, dialogRef);
  };

  async function handleBlock() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await createBlock({ userId: user.userId, kind: 'block' });
      onBlocked();
    } catch (err) {
      setError((err as ApiError).message ?? 'Une erreur est survenue. Veuillez réessayer.');
      setPending(false);
    }
  }

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 80,
        background: 'rgba(22,19,15,.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        style={{
          width: 340,
          maxWidth: '100%',
          maxHeight: 'calc(100dvh - 48px)',
          overflowY: 'auto',
          background: 'var(--surface)',
          color: 'var(--ink)',
          border: '1px solid var(--ink)',
          borderRadius: 4,
          outline: 'none',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 11,
            padding: '11px 14px',
            borderBottom: '1px solid var(--line)',
          }}
        >
          <div id={titleId} style={{ fontFamily: 'var(--font-display)', fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase' }}>
            Bloquer {user.name} ?
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            style={{ marginLeft: 'auto', background: 'none', border: 'none', color: 'var(--muted2)', cursor: 'pointer', padding: 0, minWidth: 28, minHeight: 28, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
          >
            <XIcon size={14} />
          </button>
        </div>

        <div style={{ padding: '13px 14px' }}>
          <p style={{ fontSize: 12, lineHeight: 1.55, margin: 0, color: 'var(--muted)' }}>
            Cette personne ne pourra plus vous envoyer de messages, d&apos;invitations ni de demandes de
            contact. Vous ne verrez plus ses commentaires.
          </p>
          {error && (
            <p id={errorId} role="alert" style={{ fontSize: 12, color: 'var(--red-text)', fontWeight: 700, margin: '12px 0 0' }}>
              {error}
            </p>
          )}
        </div>

        <div
          style={{
            display: 'flex',
            gap: 7,
            padding: '11px 14px',
            borderTop: '1px solid var(--line)',
            background: 'var(--surface2)',
          }}
        >
          <button type="button" onClick={onClose} className="ep-btn-secondary" style={footerBtn}>
            Annuler
          </button>
          <button
            type="button"
            onClick={() => void handleBlock()}
            disabled={pending}
            aria-describedby={error ? errorId : undefined}
            className="ep-btn-danger"
            style={footerBtn}
          >
            {pending ? 'Blocage…' : 'Bloquer'}
          </button>
        </div>
      </div>
    </div>
  );
}
