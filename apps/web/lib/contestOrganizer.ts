import type { ContestContentType, ContestLengthType, ContestLevel, OrganizerContestState } from '@encre-et-plume/shared';

export const CONTENT_TYPE_LABEL: Record<ContestContentType, string> = { manga: 'Manga', roman: 'Roman', illustration: 'Illustration' };
export const LEVEL_LABEL: Record<ContestLevel, string> = {
  debutant: 'Débutant', intermediaire: 'Intermédiaire', confirme: 'Confirmé', expert: 'Expert', ouvert: 'Ouvert à toutes et tous',
};
export const STATE_LABEL: Record<OrganizerContestState, string> = { draft: 'Brouillon', pending: 'En attente', live: 'En cours', closed: 'Terminé', results: 'Résultats publiés' };

export const rankLabel = (i: number) => (i === 0 ? '1re place' : `${i + 1}e place`);
/** Prize lines are stored « 1re place : texte »; the form edits only the text. */
export const prizeText = (line: string) => line.replace(/^[^:]*:\s*/, '');
export const LENGTH_LABEL: Record<ContestLengthType, string> = {
  oneshot: 'One-shot', court: 'Court (2 à 15 chapitres)', long: 'Long (15 chapitres et plus)', complete: 'Histoire complète',
  'illustration-seule': 'Illustration seule', serie: 'Série',
};
