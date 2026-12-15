'use client';

// Shared a11y for a modal dialog: scroll lock, initial focus (default the first control, or the one
// you pass), Escape closes, Tab/Shift+Tab stay inside, focus returns to the opener on close.
// Extracted from AD-1's role confirm dialog; AD-2's report panel reuses it.
import { useEffect, useRef, type RefObject } from 'react';
import { useScrollLock } from './useScrollLock';

const FOCUSABLE = 'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), a[href]';

export function useModalDialog(dialogRef: RefObject<HTMLElement | null>, onClose: () => void, busy: boolean, initialFocus?: RefObject<HTMLElement | null>) {
  useScrollLock(true);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const target = initialFocus?.current ?? dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE);
    target?.focus();
    return () => opener?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- focus once, on open
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) return closeRef.current();
      if (e.key !== 'Tab' || !dialogRef.current) return;
      const f = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (!dialogRef.current.contains(document.activeElement)) {
        // A modal opened over this one (AD-12: a confirmation over a drawer) owns the focus: leave it there.
        const other = (document.activeElement as HTMLElement | null)?.closest('[aria-modal="true"]');
        if (other && other !== dialogRef.current) return;
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, dialogRef]);
}
