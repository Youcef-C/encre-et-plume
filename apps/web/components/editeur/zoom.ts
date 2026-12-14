// CS-17 — editor zoom: pure helpers + the persisted-level hook. View state only (localStorage).
import { useCallback, useEffect, useState } from 'react';

export const ZOOM_MIN = 50;
export const ZOOM_MAX = 200;
const STEP = 25;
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

/** Zoom level (percent) remembered per user. `null` stored = nothing yet: caller picks the default. */
export function useEditorZoom(userId: string | undefined, fallback: () => number) {
  const [zoom, setZoomState] = useState(100);
  useEffect(() => {
    setZoomState(userId ? (readZoom(userId) ?? fallback()) : 100);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- restore once per user
  }, [userId]);
  const setZoom = useCallback(
    (z: number) => {
      const v = clampZoom(z);
      setZoomState(v);
      if (!userId) return;
      try {
        // ponytail: 100% is the default, so it clears the key instead of storing it
        if (v === 100) localStorage.removeItem(key(userId));
        else localStorage.setItem(key(userId), String(v));
      } catch {
        /* private mode */
      }
    },
    [userId],
  );
  return [zoom, setZoom] as const;
}
