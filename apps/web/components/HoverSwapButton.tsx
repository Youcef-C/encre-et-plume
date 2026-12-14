'use client';

import { useState } from 'react';

// MC-8 (D12): a single button whose label swaps to the "undo" action on hover/focus (Twitter
// follow→unfollow pattern). Clicking always performs the undo action; the visible rest label shows
// the current state. aria-label stays the action so screen readers announce what a click does.
// The undo face is the destructive two-step idiom (.ep-btn-danger-outline).
export default function HoverSwapButton({
  restLabel,
  hoverLabel,
  ariaLabel,
  pressed,
  disabled,
  compact,
  idleIntent,
  style,
  onClick,
}: {
  restLabel: React.ReactNode;
  hoverLabel: string;
  ariaLabel: string;
  pressed?: boolean;
  disabled?: boolean;
  /** Dense size (`.ep-btn-compact--<intent>`), e.g. next to a credit line. */
  compact?: boolean;
  /** When set, the button shows this intent and does not swap (e.g. « Suivre » before following), so one element keeps focus across states. */
  idleIntent?: 'primary';
  style?: React.CSSProperties;
  onClick: () => void;
}) {
  const [hover, setHover] = useState(false);
  const active = hover && !idleIntent;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      aria-pressed={pressed}
      disabled={disabled}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setHover(true)}
      onBlur={() => setHover(false)}
      className={idleIntent ? (compact ? 'ep-btn-compact ep-btn-compact--primary' : 'ep-btn-primary') : compact ? `ep-btn-compact ep-btn-compact--${active ? 'danger' : 'secondary'}` : active ? 'ep-btn-danger-outline' : 'ep-btn-secondary'}
      style={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, ...(idleIntent ? {} : compact ? { minWidth: 112 } : { fontSize: 12, padding: '10px 14px', minWidth: 150 }), ...style }}
    >
      {active ? hoverLabel : restLabel}
    </button>
  );
}

