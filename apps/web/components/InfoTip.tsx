'use client';

// AD-1: a « ! » icon whose tooltip holds the detail a table cell has no room for (ban reason, suspension end).
// Opens on mouse hover and keyboard focus, toggles on click/tap, closes on Escape, pointer leave and blur.
// Anchoring (fixed, top layer, clamped, re-placed on scroll/resize) is the shared useAnchoredPopover.
import { useRef, useState } from 'react';
import { WarningIcon } from './icons';
import { anchoredPanelStyle, useAnchoredPopover } from './useAnchoredPopover';

const WIDTH = 260;

export default function InfoTip({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  // A tap focuses the button before its click: that focus must not open the tooltip the click then closes.
  const pointerFocus = useRef(false);
  const { rootRef, triggerRef, panelRef, pos } = useAnchoredPopover(open, () => setOpen(false), { width: WIDTH });
  return (
    <span ref={rootRef} style={{ display: 'inline-flex' }}>
      <button
        ref={triggerRef}
        type="button"
        className="ep-infotip"
        aria-label={label}
        aria-expanded={open}
        // A mouse click lands on an already hovered icon: keep it open. Touch and keyboard activations toggle.
        onClick={(e) => { pointerFocus.current = false; setOpen((o) => ((e.nativeEvent as PointerEvent).pointerType === 'mouse' ? true : !o)); }}
        // Touch taps emit a compatibility mouseenter first: only a real mouse hovers.
        onPointerEnter={(e) => e.pointerType === 'mouse' && setOpen(true)}
        onPointerLeave={(e) => e.pointerType === 'mouse' && setOpen(false)}
        onPointerDown={(e) => { if (e.pointerType !== 'mouse') pointerFocus.current = true; }}
        onFocus={() => { if (!pointerFocus.current) setOpen(true); }}
        onBlur={() => { pointerFocus.current = false; setOpen(false); }}
        style={{ all: 'unset', position: 'relative', cursor: 'help', display: 'inline-flex', alignItems: 'center', minWidth: 20, minHeight: 20, justifyContent: 'center', color: 'var(--red-text)' }}
      >
        <WarningIcon size={14} />
      </button>
      {open && (
        <div ref={panelRef} role="tooltip" style={{ ...anchoredPanelStyle(pos, WIDTH), padding: '8px 10px', fontSize: 12, fontWeight: 400, lineHeight: 1.4, color: 'var(--ink)', whiteSpace: 'normal', overflowWrap: 'anywhere', textTransform: 'none', letterSpacing: 0 }}>
          {children}
        </div>
      )}
    </span>
  );
}
