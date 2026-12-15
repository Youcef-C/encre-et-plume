'use client';

// DR-6 FE-T2 (FE-2, FE-10, FE-11) — in-page fullscreen overlay for the artwork. Mirrors QuickPreview's
// a11y pattern (role="dialog" aria-modal, focus-in on open, Esc + backdrop-click + close dismiss).
// Ponytail: an in-page overlay, not the native Fullscreen API (simpler, testable, no cross-instance concern).
// Redesign P19 « plein écran »: near-black stage, the image centred, a 32px paper close square
// pinned top-right.
import { useEffect, useRef } from 'react';
import { useScrollLock } from '../../lib/useScrollLock';
import type { IllustrationDetail } from '@encre-et-plume/shared';
import { coverStyle } from '../../lib/cover';
import { XIcon } from '../icons';

export default function IllustrationFullscreen({ detail, onClose }: { detail: IllustrationDetail; onClose: () => void }) {
  useScrollLock();
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    dialogRef.current?.focus();
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      role="presentation"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 60,
        background: 'rgba(15,15,16,.94)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={detail.title}
        tabIndex={-1}
        style={{ position: 'relative', display: 'inline-flex', maxWidth: '92vw', maxHeight: '92dvh' }}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Fermer"
          style={{
            position: 'fixed',
            top: 12,
            right: 14,
            zIndex: 1,
            width: 32,
            height: 32,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            border: 'none',
            borderRadius: 4,
            background: 'var(--paper)',
            color: 'var(--ink)',
            cursor: 'pointer',
            padding: 0,
          }}
        >
          <XIcon size={14} />
        </button>
        {/* Real <img> so the border hugs the actual image edges, not a letterboxed box. */}
        {detail.image ? (
          <img
            src={detail.image}
            alt={detail.title}
            style={{
              display: 'block',
              maxWidth: '90vw',
              maxHeight: '88dvh',
              width: 'auto',
              height: 'auto',
              objectFit: 'contain',
              border: '1px solid var(--line)',
              background: 'var(--thumb)',
            }}
          />
        ) : (
          <div
            role="img"
            aria-label={detail.title}
            style={{ width: 'min(85vw, 62dvh)', height: '85dvh', border: '1px solid var(--line)', ...coverStyle(detail.id, detail.image, 'contain') }}
          />
        )}
      </div>
    </div>
  );
}
