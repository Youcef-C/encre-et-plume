'use client';

// MC-10 — shared "⋯" overflow menu (profile actions, DM thread header, review rows). Popover styled
// like the ContactsClient row menu: ink border, card bg, hard offset shadow; closes on outside click
// or Esc. `label` names the target user for a11y (aria-label on both the trigger and the menu).
//
// MC-15 R2-B: the anchoring + dismissal live in `useAnchoredPopover` so the « qui a aimé » list can
// reuse it verbatim instead of hand-rolling a fourth popover. This component keeps the MENU idiom.
import { useEffect, useState } from 'react';
import { anchoredPanelStyle, useAnchoredPopover } from './useAnchoredPopover';

export function MenuItem({
  children,
  onClick,
  accent,
  ariaLabel,
}: {
  children: React.ReactNode;
  onClick: () => void;
  accent?: boolean;
  /** Overrides the visible-text accessible name to include the target user (MC-10 F9/F10). */
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className="ep-menu-item"
      aria-label={ariaLabel}
      onClick={onClick}
      style={{
        display: 'block',
        width: '100%',
        textAlign: 'left',
        padding: '8px 13px',
        border: 'none',
        background: 'none',
        cursor: 'pointer',
        fontSize: 13,
        fontWeight: 400,
        color: accent ? 'var(--red-text)' : 'var(--ink)',
        fontFamily: 'inherit',
      }}
    >
      {children}
    </button>
  );
}

export default function OverflowMenu({
  label,
  triggerStyle,
  width = 220,
  /**
   * 'below' hangs under the trigger (default); 'left' / 'right' are side flyouts glued to that edge
   * of the trigger. Chat bubbles pick the side that points toward the middle of the thread (R3-1).
   */
  placement = 'below',
  anchorPoint,
  onDismiss,
  children,
}: {
  label: string;
  /**
   * Context-menu mode (AD-1): no trigger is rendered; the menu is open while a point is given and sits
   * at that viewport point. `onDismiss(restoreFocus)` tells the owner to clear the point.
   */
  anchorPoint?: { x: number; y: number } | null;
  onDismiss?: (restoreFocus: boolean) => void;
  triggerStyle?: React.CSSProperties;
  width?: number;
  placement?: 'below' | 'left' | 'right';
  children: (close: () => void) => React.ReactNode;
}) {
  const [openState, setOpen] = useState(false);
  const pointMode = anchorPoint !== undefined;
  const open = pointMode ? anchorPoint !== null : openState;
  /** Escape and picking an item put focus back where it came from; an outside click never steals it. */
  const { rootRef, triggerRef, panelRef, pos } = useAnchoredPopover(
    open,
    (restoreFocus) => {
      if (pointMode) return onDismiss?.(restoreFocus);
      setOpen(false);
      if (restoreFocus) triggerRef.current?.focus();
    },
    { width, placement, point: anchorPoint },
  );
  const close = () => {
    if (pointMode) return onDismiss?.(true);
    setOpen(false);
    triggerRef.current?.focus();
  };
  // Context menu: focus moves into the menu when it opens.
  useEffect(() => {
    if (pointMode && open) panelRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [pointMode, open, panelRef]);

  return (
    <div ref={rootRef} style={{ position: 'relative' }}>
      {!pointMode && <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        style={{
          fontSize: 14,
          lineHeight: 1,
          minWidth: 36,
          minHeight: 36,
          border: '1px solid var(--line)',
          borderRadius: 4,
          background: 'var(--surface)',
          color: 'var(--ink)',
          cursor: 'pointer',
          fontFamily: 'inherit',
          ...triggerStyle,
        }}
      >
        <span aria-hidden="true">⋯</span>
      </button>}
      {open && (
        <div ref={panelRef} role="menu" aria-label={label} style={anchoredPanelStyle(pos, width)}>
          {children(close)}
        </div>
      )}
    </div>
  );
}
