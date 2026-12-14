import type { KeyboardEvent } from 'react';

/** Roving-tabindex arrow keys for a `role="radiogroup"` of buttons: select and focus the neighbour (wraps). */
export function radioArrowKeys(e: KeyboardEvent<HTMLElement>, index: number, length: number, select: (next: number) => void): void {
  const step = ({ ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 } as Record<string, number>)[e.key];
  if (!step) return;
  e.preventDefault();
  const next = (index + step + length) % length;
  select(next);
  (e.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
}
