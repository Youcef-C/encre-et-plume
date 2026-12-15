// CS-17 — editor zoom: pure helpers + the persisted-level hook. View state only (localStorage).
import { useCallback, useLayoutEffect, useState } from 'react';

export const ZOOM_MIN = 50;
export const ZOOM_MAX = 200;
const STEP = 25;
/** Accumulated wheel/pinch deltaY that makes one zoom step. */
export const WHEEL_STEP = 60;
/** Layout width of the writing sheet at 100% (matches `.ep-ed-sheet` max-width). */
export const SHEET_W = 460;

export const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z)));

/** Next multiple of 25 in the given direction (a fit level such as 76% snaps to 100% / 75%). */
export function stepZoom(z: number, dir: 1 | -1): number {
  const next = dir > 0 ? (Math.floor(z / STEP) + 1) * STEP : (Math.ceil(z / STEP) - 1) * STEP;
  return clampZoom(next);
}

/** The zoom at which the sheet exactly fills `width` px (the canvas content box). */
export const fitZoom = (width: number) => (width > 0 ? clampZoom((width / SHEET_W) * 100) : 100);

const key = (userId: string) => `ep:editorZoom:${userId}`;

export function readZoom(userId: string): number | null {
  try {
    const n = Number(localStorage.getItem(key(userId)));
    return n >= ZOOM_MIN && n <= ZOOM_MAX ? n : null;
  } catch {
    return null; // private mode
  }
}

/**
 * Zoom level (percent) remembered per user. A stored level (any value, 100 included, set by a deliberate
 * choice) wins; with none the level is the auto "fit" default (`measureFit`, re-measured on resize) (nothing is stored). The stored level is read in the initial state / a layout effect, so the first
 * paint is already at the right level.
 */
export function useEditorZoom(userId: string | undefined, measureFit: () => number) {
  const [explicit, setExplicit] = useState<number | null>(() => (userId ? readZoom(userId) : null));
  const [auto, setAutoLevel] = useState(100);
  useLayoutEffect(() => {
    setExplicit(userId ? readZoom(userId) : null);
  }, [userId]);
  useLayoutEffect(() => {
    if (explicit != null) return;
    const apply = () => setAutoLevel(Math.min(100, measureFit()));
    apply();
    window.addEventListener('resize', apply);
    return () => window.removeEventListener('resize', apply);
  }, [explicit, measureFit]);
  const setZoom = useCallback(
    (z: number) => {
      const v = clampZoom(z);
      setExplicit(v);
      if (!userId) return;
      try {
        localStorage.setItem(key(userId), String(v));
      } catch {
        /* private mode */
      }
    },
    [userId],
  );
  return [explicit ?? auto, setZoom] as const;
}
