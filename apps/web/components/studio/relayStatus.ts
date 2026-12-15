// Studio 2C — the twelve « Statut » values of the Relais legend, « les mêmes dans tout le studio ».
// DERIVED, never stored (studio.md D4): stage + linked files + open corrections + who holds the planche.
import type { PageStage, WorkspaceMember, WorkspacePage } from '@encre-et-plume/shared';

/** A member's crafts — the explicit role when set, else the credited roles. */
export const memberRoles = (m?: WorkspaceMember): string[] => (m ? (m.role ? [m.role] : m.roles) : []);

/** A 'YYYY-MM-DD' échéance as a local date (no UTC shift). */
export function localDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y!, m! - 1, d!);
}
/** Whole calendar days from today to a 'YYYY-MM-DD' date (negative = past). */
export function daysUntil(iso: string): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((localDate(iso).getTime() - today.getTime()) / 86_400_000);
}

export type RelayStatusKey =
  | 'scenario_a_ecrire'
  | 'scenario_a_figer'
  | 'nemu_a_commencer'
  | 'nemu_en_cours'
  | 'nemu_en_relecture'
  | 'corrections'
  | 'propre_a_faire'
  | 'encrage_a_commencer'
  | 'encrage_en_cours'
  | 'prete_a_valider'
  | 'validee'
  | 'sans_main';

/** The legend table, in the redesign's order (copy verbatim). */
export const RELAY_STATUSES: { key: RelayStatusKey; label: string; stage: PageStage | null; meaning: string }[] = [
  { key: 'scenario_a_ecrire', label: 'Scénario à écrire', stage: 'scenario', meaning: 'La planche existe dans le chemin de fer, son texte est vide.' },
  { key: 'scenario_a_figer', label: 'Scénario à figer', stage: 'scenario', meaning: 'Le texte est écrit ; il attend la version qui bloquera le dessin.' },
  { key: 'nemu_a_commencer', label: 'Nemu à commencer', stage: 'nemu', meaning: 'Scénario figé, aucun fichier de nemu déposé.' },
  { key: 'nemu_en_cours', label: 'Nemu en cours', stage: 'nemu', meaning: 'Un nemu est déposé et retravaillé.' },
  { key: 'nemu_en_relecture', label: 'Nemu en relecture', stage: 'nemu', meaning: 'Le nemu est déposé, le scénario le relit avant la suite.' },
  { key: 'corrections', label: 'Corrections à traiter', stage: 'corrections', meaning: 'N corrections ouvertes ; elles bloquent la validation.' },
  { key: 'propre_a_faire', label: 'Propre à faire', stage: 'propre', meaning: 'Nemu accepté, le trait propre reste à passer.' },
  { key: 'encrage_a_commencer', label: 'Encrage à commencer', stage: 'encrage', meaning: 'Trait propre prêt, aucun fichier d’encrage déposé.' },
  { key: 'encrage_en_cours', label: 'Encrage en cours', stage: 'encrage', meaning: 'Un encrage est déposé et retravaillé.' },
  { key: 'prete_a_valider', label: 'Prête à valider', stage: 'encrage', meaning: 'Encrage déposé, zéro correction ouverte.' },
  { key: 'validee', label: 'Validée', stage: 'valide', meaning: 'Plus rien à faire : la planche part telle quelle à la publication.' },
  { key: 'sans_main', label: 'Sans main', stage: null, meaning: 'Personne n’est attendu dessus, quelle que soit l’étape.' },
];

const BY_KEY = new Map(RELAY_STATUSES.map((s) => [s.key, s]));

/**
 * The planche's status. `holderRoles` = the holder's role(s) on this work (scenariste / dessinateur):
 * a deposited drawing held by a scénariste is being REVIEWED (Nemu en relecture, Prête à valider); held
 * by whoever draws — or by someone whose role is unknown — it is being WORKED (… en cours).
 *
 * « A drawing is deposited » reads the file's `kind` when it has one (nemu at Nemu, encrage at Encrage);
 * files imported before the rework have no kind, so any `dessin`/`page` file counts for them.
 */
export function relayStatus(
  page: Pick<WorkspacePage, 'stage' | 'linkedFiles' | 'openCorrectionCount' | 'assignees'>,
  holderRoles: string[] = [],
): { key: RelayStatusKey; label: string; alert: boolean; count?: number } {
  const out = (key: RelayStatusKey, count?: number) => ({ key, label: BY_KEY.get(key)!.label, alert: key === 'corrections', count });
  if (page.stage === 'valide') return out('validee');
  if (!page.assignees.length) return out('sans_main');

  const deposited = (kind: 'nemu' | 'encrage') =>
    page.linkedFiles.some((f) => (f.kind ? f.kind === kind : f.type === 'dessin' || f.type === 'page'));
  const reviewing = holderRoles.length > 0 && !holderRoles.includes('dessinateur');
  switch (page.stage) {
    case 'scenario':
      return out(page.linkedFiles.some((f) => f.type === 'scenario') ? 'scenario_a_figer' : 'scenario_a_ecrire');
    case 'nemu':
      return out(!deposited('nemu') ? 'nemu_a_commencer' : reviewing ? 'nemu_en_relecture' : 'nemu_en_cours');
    case 'corrections': {
      const n = page.openCorrectionCount;
      return out('corrections', n || undefined); // the open count shows beside the label (« Corrections à traiter 3 »)
    }
    case 'propre':
      return out('propre_a_faire');
    case 'encrage':
      return out(!deposited('encrage') ? 'encrage_a_commencer' : reviewing && page.openCorrectionCount === 0 ? 'prete_a_valider' : 'encrage_en_cours');
  }
}
