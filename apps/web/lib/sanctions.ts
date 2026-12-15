// AD-13: the wording of a sanction, shared by the staff history, the sanctioned person's notice and the appeal page.
import { SANCTION_LEVEL_LABEL, SUSPENSION_DURATION_LABEL, type SanctionDto } from '@encre-et-plume/shared';

export const fmtDateTime = (iso: string) => new Date(iso).toLocaleString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export const fmtDay = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });

/** « Votre compte est suspendu jusqu'au 20 décembre 2026 à 10:00. », « Votre compte est banni. », « Vous avez reçu un avertissement. » */
export function sanctionHeadline(s: SanctionDto): string {
  if (s.level === 'warning') return 'Vous avez reçu un avertissement.';
  if (s.level === 'ban') return s.liftedAt ? 'Votre bannissement a été levé.' : 'Votre compte est banni.';
  if (s.liftedAt || !s.active) return 'Votre suspension est terminée.';
  return `Votre compte est suspendu jusqu'au ${fmtDateTime(s.endsAt!)}.`;
}

/** The banner's line, from the notice folded into /auth/me. */
export const noticeHeadline = (n: { level: 'warning' | 'suspension'; endsAt: string | null }) =>
  n.level === 'warning' ? 'Vous avez reçu un avertissement.' : `Votre compte est suspendu jusqu'au ${fmtDateTime(n.endsAt!)}.`;

/** The level, with the length of a suspension (« Suspension temporaire, 7 j »). */
export function levelWithDuration(level: SanctionDto['level'], startsAt: string, endsAt: string | null): string {
  if (level !== 'suspension' || !endsAt) return SANCTION_LEVEL_LABEL[level];
  const h = Math.round((new Date(endsAt).getTime() - new Date(startsAt).getTime()) / 3_600_000);
  return SUSPENSION_DURATION_LABEL[h] ? `${SANCTION_LEVEL_LABEL[level]}, ${SUSPENSION_DURATION_LABEL[h]}` : SANCTION_LEVEL_LABEL[level];
}
