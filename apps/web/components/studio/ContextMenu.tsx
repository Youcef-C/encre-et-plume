'use client';

// Studio context menu (right-click on a vignette, the « ＋ » card…). Redesign: header row (Anton 11,
// tracked) + 13px rows + line separators + an optional grey footnote. Floating-layer rule: fixed at the
// pointer (or the trigger's corner for keyboard), clamped into the viewport, top layer via `popover`
// where the browser has it, closed on outside click / Escape / scroll.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface MenuPoint {
  x: number;
  y: number;
}

export default function ContextMenu({
  at,
  label,
  onClose,
  width = 268,
  children,
}: {
  at: MenuPoint;
  label: string;
  onClose: () => void;
  width?: number;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const h = el.offsetHeight;
    const clamp = (v: number, size: number, vp: number) => Math.min(Math.max(8, v), Math.max(8, vp - size - 8));
    setPos({ x: clamp(at.x, width, window.innerWidth), y: clamp(at.y, h, window.innerHeight) });
    if (typeof el.showPopover === 'function' && !el.hasAttribute('popover')) {
      el.setAttribute('popover', 'manual');
      el.showPopover();
    }
    // Focus the first item so the menu is keyboard-operable straight away.
    el.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')?.focus();
  }, [at, width, children]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? []);
        if (!items.length) return;
        e.preventDefault();
        const i = items.indexOf(document.activeElement as HTMLElement);
        items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      }
    };
    const onScroll = () => onClose();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      style={{
        position: 'fixed',
        top: pos.y,
        left: pos.x,
        right: 'auto',
        bottom: 'auto',
        margin: 0,
        padding: 0,
        width,
        zIndex: 70,
        background: 'var(--surface)',
        color: 'var(--ink)',
        border: '1px solid var(--ink)',
        borderRadius: 4,
        overflow: 'hidden',
      }}
    >
      {children}
    </div>
  );
}

/** Menu title row: « PLANCHE 07 ……… Encrage v5 » (parts via <Parts>, never a « · »). */
export function MenuHead({ title, meta }: { title: React.ReactNode; meta?: React.ReactNode }) {
  return (
    <div style={{ padding: '10px 13px', borderBottom: '1px solid var(--line)', display: 'flex', alignItems: 'center', gap: 8 }}>
      <span style={{ fontFamily: 'var(--font-display)', fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase' }}>{title}</span>
      {meta && <span style={{ marginLeft: 'auto', fontSize: 10, fontWeight: 700, color: 'var(--muted2)' }}>{meta}</span>}
    </div>
  );
}

export function MenuRow({
  children,
  onClick,
  hint,
  hintRed,
  strong,
  danger,
  disabled,
  sep,
}: {
  children: React.ReactNode;
  onClick?: () => void;
  hint?: React.ReactNode;
  hintRed?: boolean;
  strong?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /** Draw a separator line above this row. */
  sep?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      aria-disabled={disabled || undefined}
      className={danger ? 'ep-menu-item ep-menu-item--danger' : 'ep-menu-item'}
      onClick={disabled ? undefined : onClick}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        width: '100%',
        textAlign: 'left',
        padding: '7px 13px',
        border: 'none',
        borderTop: sep ? '1px solid var(--line)' : 'none',
        marginTop: sep ? 5 : 0,
        fontSize: 13,
        fontWeight: strong || danger ? 700 : 400,
        fontFamily: 'var(--font-body)',
        // Colours come from .ep-menu-item(--danger): an inline red here outranked the hover rule and left
        // a red label on the solid red hover fill (owner 2026-12-13, « Supprimer la planche »).
        color: disabled ? 'var(--muted2)' : undefined,
        cursor: disabled ? 'not-allowed' : 'pointer',
      }}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>{children}</span>
      {hint != null && (
        <span style={{ marginLeft: 'auto', fontSize: 11, fontWeight: hintRed ? 700 : 400, color: danger ? 'inherit' : hintRed ? 'var(--red-text)' : 'var(--muted2)' }}>
          {hint}
        </span>
      )}
    </button>
  );
}

export function MenuNote({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ padding: '10px 13px', background: 'var(--paper)', borderTop: '1px solid var(--line)', fontSize: 11, color: 'var(--muted)', lineHeight: 1.45 }}>
      {children}
    </div>
  );
}
