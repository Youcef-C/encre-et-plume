'use client';

// Studio resizable panels (owner, 2026-12-13): every split between two sections can be dragged —
// side-by-side panels horizontally, stacked sections vertically. One hook (the size, clamped and
// remembered per screen) + one handle (pointer drag, keyboard, double-click to reset).
//
// Use: put <Splitter> INSIDE the resizable panel, on the edge that touches its neighbour (the panel
// needs `position: relative`), and feed the size to the panel through a CSS custom property:
//   const left = usePanelSize('atelier-left', 268, 200, 460);
//   <aside style={{ '--atelier-left': `${left.size}px` } as React.CSSProperties}> … <Splitter edge="end" {...left} label="…" /> </aside>
//   .ep-atelier-left { width: var(--atelier-left, 268px); }
import { useCallback, useEffect, useRef, useState } from 'react';

const STORAGE_PREFIX = 'ep-studio-size:';
const STEP = 16; // keyboard nudge (px)

export interface PanelSize {
  size: number;
  setSize: (px: number) => void;
  reset: () => void;
  min: number;
  max: number;
}

/** A panel's size in px: clamped to [min, max], remembered in localStorage under `key`. */
/** The saved size, clamped — null when none (or no storage). */
function readSaved(key: string, min: number, max: number): number | null {
  if (typeof window === 'undefined') return null;
  try {
    const saved = Number(localStorage.getItem(STORAGE_PREFIX + key));
    return saved ? Math.round(Math.min(max, Math.max(min, saved))) : null;
  } catch {
    return null; // private mode — the default size is fine
  }
}

export function usePanelSize(key: string, initial: number, min: number, max: number): PanelSize {
  // Read the saved size on the FIRST render, not in an effect: a panel that remounts (the editor on every
  // planche switch) must not paint the default width for a frame and then jump. Studio panels are only
  // ever rendered on the client (after the workspace fetch), so there is no SSR markup to disagree with.
  const [size, setRaw] = useState(() => readSaved(key, min, max) ?? initial);
  const clamp = useCallback((px: number) => Math.round(Math.min(max, Math.max(min, px))), [min, max]);

  // A key change (another screen reusing the component) re-reads its own saved size.
  useEffect(() => {
    setRaw(readSaved(key, min, max) ?? initial);
  }, [key, min, max, initial]);

  const setSize = useCallback(
    (px: number) => {
      const next = clamp(px);
      setRaw(next);
      try {
        localStorage.setItem(STORAGE_PREFIX + key, String(next));
      } catch {
        /* ignore */
      }
    },
    [key, clamp],
  );

  const reset = useCallback(() => {
    setRaw(initial);
    try {
      localStorage.removeItem(STORAGE_PREFIX + key);
    } catch {
      /* ignore */
    }
  }, [key, initial]);

  return { size, setSize, reset, min, max };
}

/** True while the viewport is at least `px` wide — splitters only exist where panels sit side by side. */
function useMinWidth(px: number | undefined): boolean {
  // Measured on the first render too (client-only panels, like usePanelSize), so a remounted handle is
  // there from its first frame instead of popping in after an effect.
  const [ok, setOk] = useState(() => {
    if (px === undefined) return true;
    if (typeof window === 'undefined') return false;
    return typeof window.matchMedia !== 'function' || window.matchMedia(`(min-width: ${px}px)`).matches;
  });
  useEffect(() => {
    if (px === undefined || typeof window.matchMedia !== 'function') {
      setOk(true);
      return;
    }
    const mq = window.matchMedia(`(min-width: ${px}px)`);
    const on = () => setOk(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [px]);
  return ok;
}

/**
 * The drag handle. `orientation="vertical"` = a vertical bar that resizes WIDTH (side-by-side panels);
 * `"horizontal"` = a horizontal bar that resizes HEIGHT (stacked sections). `edge` = which edge of the
 * panel the handle sits on — dragging toward the outside of the panel grows it.
 */
export function Splitter({
  size,
  setSize,
  reset,
  min,
  max,
  edge,
  orientation = 'vertical',
  label,
  minViewport,
}: PanelSize & {
  edge: 'start' | 'end';
  orientation?: 'vertical' | 'horizontal';
  /** Accessible name, e.g. « Redimensionner le panneau des chapitres ». */
  label: string;
  /** Render only from this viewport width up (below it the layout stacks and nothing is resizable). */
  minViewport?: number;
}) {
  const visible = useMinWidth(minViewport);
  const drag = useRef<{ start: number; from: number } | null>(null);
  const [active, setActive] = useState(false);
  const horizontalBar = orientation === 'horizontal';
  const sign = edge === 'end' ? 1 : -1;

  if (!visible) return null;

  return (
    <div
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      aria-valuenow={size}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title="Glisser pour redimensionner, double-clic pour rétablir"
      className={`ep-splitter ep-splitter--${orientation} ep-splitter--${edge}${active ? ' is-active' : ''}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        drag.current = { start: horizontalBar ? e.clientY : e.clientX, from: size };
        setActive(true);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const pos = horizontalBar ? e.clientY : e.clientX;
        setSize(d.from + sign * (pos - d.start));
      }}
      onPointerUp={(e) => {
        drag.current = null;
        setActive(false);
        (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
      }}
      onPointerCancel={() => {
        drag.current = null;
        setActive(false);
      }}
      onDoubleClick={reset}
      onKeyDown={(e) => {
        const grow = horizontalBar ? (edge === 'end' ? 'ArrowDown' : 'ArrowUp') : edge === 'end' ? 'ArrowRight' : 'ArrowLeft';
        const shrink = horizontalBar ? (edge === 'end' ? 'ArrowUp' : 'ArrowDown') : edge === 'end' ? 'ArrowLeft' : 'ArrowRight';
        if (e.key === grow) setSize(size + STEP);
        else if (e.key === shrink) setSize(size - STEP);
        else if (e.key === 'Home') setSize(min);
        else if (e.key === 'End') setSize(max);
        else if (e.key === 'Enter') reset();
        else return;
        e.preventDefault();
      }}
    />
  );
}
