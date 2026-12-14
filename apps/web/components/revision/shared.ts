// CS-5 — the correction status colour shared by the canvas pins (Studio 1D Atelier).
import type { CorrectionStatus } from '@encre-et-plume/shared';

/** Pin colour derived from status: red while open (à corriger / en cours — the label says which),
 *  green once corrigé. Tokens only, so the dark theme follows. */
export function statusColor(status: CorrectionStatus): string {
  return status === 'corrige' ? 'var(--green)' : 'var(--red)';
}
