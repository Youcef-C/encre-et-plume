import type { UserRole } from './auth.js';

// AD-10: the user action log. One row per action, actor-based (an admin's role change on someone lands in the
// admin's log, the person as the target). Append-only: no edit or delete endpoint exists.
// Two writers: the API's ActionLogService.record() (session events, best-effort) and Postgres triggers that
// mirror every existing audit record in the same transaction (migration 20261216400000_ad10_user_action_log).
export const ACTION_TYPES = [
  'signup',
  'login',
  'logout',
  'profile_update',
  'preferences_update',
  'role_change', // AD-1 RoleChangeAudit
  'report_action', // AD-2 ReportAction
  'moderation', // AD-4/5/6 ModerationAction
  'sanction_issued', // AD-6/13 Sanction
  'sanction_lifted',
  'sanction_acknowledged',
  'appeal_filed', // AD-13 Appeal
  'appeal_decided',
  'editor_verification_requested', // AD-3 EditorVerificationRequest
  'editor_verification_decided',
  'contest_action', // PE-6/AD-9 ContestEntryAudit
  'group_change', // CS-10/16 GroupEvent
  'contract_status', // PE-4 ContractEvent
] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

export const ACTION_TYPE_LABEL: Record<ActionType, string> = {
  signup: 'Inscription',
  login: 'Connexion',
  logout: 'Déconnexion',
  profile_update: 'Profil modifié',
  preferences_update: 'Préférences modifiées',
  role_change: 'Rôle modifié',
  report_action: 'Décision sur un signalement',
  moderation: "Modération d'un contenu",
  sanction_issued: 'Sanction prononcée',
  sanction_lifted: 'Sanction levée',
  sanction_acknowledged: 'Avertissement pris en compte',
  appeal_filed: 'Appel déposé',
  appeal_decided: 'Décision sur un appel',
  editor_verification_requested: 'Demande de vérification éditeur',
  editor_verification_decided: 'Décision de vérification éditeur',
  contest_action: 'Décision de concours',
  group_change: 'Changement dans un groupe',
  contract_status: 'Contrat mis à jour',
};

export const ACTION_TARGET_LABEL: Record<string, string> = {
  account: 'Compte',
  work: 'Œuvre',
  illustration: 'Illustration',
  comment: 'Commentaire',
  review: 'Avis',
  report: 'Signalement',
  sanction: 'Sanction',
  contest: 'Concours',
  contract: 'Contrat',
};

/** The sub-actions the mirrored audit records carry in `metadata.action` / `metadata.kind`. */
export const ACTION_DETAIL_LABEL: Record<string, string> = {
  // ReportAction.action
  claim: 'Prise en charge',
  dismiss: 'Rejet',
  resolve: 'Marqué comme traité',
  remove: 'Contenu supprimé',
  restore: 'Contenu rétabli',
  ban: 'Bannissement',
  warn: 'Avertissement',
  suspend: 'Suspension',
  // ModerationAction.action (hide is shared with the report decision)
  hide: 'Contenu masqué',
  unhide: 'Contenu rétabli',
  delete: 'Contenu supprimé',
  // ContestEntryAudit.action
  accept: 'Participation acceptée',
  reject: 'Participation refusée',
  score: 'Notes attribuées',
  comment: 'Commentaire du jury',
  ranking: 'Classement enregistré',
  results: 'Résultats publiés',
  // GroupEvent.kind
  removed: 'Membre retiré',
  left: 'Départ du groupe',
  role_changed: 'Rôle dans le groupe modifié',
  leader_changed: 'Responsabilité modifiée',
  share_changed: 'Part modifiée',
  project_deleted: 'Projet supprimé',
  project_restored: 'Projet restauré',
};

export const ACTION_LOG_PAGE_SIZE = 20;
export const ACTION_LOG_MAX_LIMIT = 50;

export interface UserActionLogItem {
  id: string;
  action: ActionType;
  targetType: string | null;
  targetId: string | null;
  /** A page for the target, when it has one (profile, work, illustration, contest...). */
  targetHref: string | null;
  metadata: Record<string, unknown> | null;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface ActionLogPage {
  items: UserActionLogItem[];
  page: number;
  pageSize: number;
  total: number;
  /** Staff view only: whose log this is. */
  person?: { id: string; displayName: string };
}

export interface ActionLogQuery {
  page?: number;
  limit?: number;
  action?: ActionType;
  from?: string; // ISO instant, inclusive
  to?: string; // ISO instant, inclusive
}

/** GET /admin/action-log/people?search=: the staff picker (no e-mail: a maintainer never sees one). */
export interface ActionLogPerson {
  id: string;
  displayName: string;
  slug: string;
  role: UserRole;
}
export interface ActionLogPeopleResponse {
  items: ActionLogPerson[];
}
