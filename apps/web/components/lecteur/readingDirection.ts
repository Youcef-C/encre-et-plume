// DR-4 delta — per-work reading direction ("Sens de lecture"). Derived from Work.format, overridable by the
// reader and remembered per reader and per work: on the server for a signed-in reader (Reader.tsx), in this
// browser-local key for a visitor only.
import type { ReadingDirection } from '@encre-et-plume/shared';
export type { ReadingDirection };

const storageKey = (slug: string) => `ep:reading-direction:${slug}`;

/** Manga-style formats read right-to-left by default; prose (Roman) and everything else read LTR. */
export function defaultDirectionForFormat(format: string | undefined): ReadingDirection {
  return format === 'Manga' || format === 'One-shot' ? 'rtl' : 'ltr';
}

export function readStoredDirection(slug: string): ReadingDirection | null {
  if (typeof window === 'undefined') return null;
  const v = window.localStorage.getItem(storageKey(slug));
  return v === 'ltr' || v === 'rtl' ? v : null;
}

export function writeStoredDirection(slug: string, direction: ReadingDirection): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(storageKey(slug), direction);
  } catch {
    // Private mode / storage disabled — the choice just isn't remembered; not fatal.
  }
}
