// PUB-8: French labels for the news categories (the badges match the home ribbon's).
import { NEWS_CATEGORIES, type NewsCategory } from '@encre-et-plume/shared';

export const NEWS_CATEGORY_LABEL: Record<NewsCategory, string> = {
  concours: 'Concours',
  a_chaud: 'À chaud',
  evenement: 'Événement',
};

export function parseNewsCategory(value: string | null): NewsCategory | undefined {
  return (NEWS_CATEGORIES as readonly string[]).includes(value ?? '') ? (value as NewsCategory) : undefined;
}

// AD-8: French labels for an article's state and the audit actions.
export const ARTICLE_STATUS_LABEL: Record<string, string> = {
  draft: 'Brouillon',
  scheduled: 'Programmé',
  pending_review: "En attente d'approbation",
  published: 'Publié',
  unpublished: 'Dépublié',
};
export const ARTICLE_ACTION_LABEL: Record<string, string> = {
  create: 'Création',
  update: 'Modification',
  submit: 'Renvoi pour approbation',
  publish: 'Publication',
  schedule: 'Programmation',
  approve: 'Approbation',
  reject: 'Refus',
  unpublish: 'Dépublication',
  unschedule: "Programmation annulée, faute d'approbation",
  delete: 'Suppression',
};
