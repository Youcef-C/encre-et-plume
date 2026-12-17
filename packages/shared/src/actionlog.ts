import type { UserRole } from './auth.js';
import type { AdminListResponse } from './admin-list.js';

// AD-10: the user action log. One row per action, actor-based (an admin's role change on someone lands in the
// admin's log, the person as the target). Append-only: no edit or delete endpoint exists.
// Two writers: the API's ActionLogService.record() (session events, subscription changes; best-effort) and
// Postgres triggers that mirror every existing audit record in the same transaction (migrations
// 20261216400000_ad10_user_action_log, 20261219000000_ad10_action_log_late_tables, 20261219100000_ad14_support_ticket_action_log;
// CS-11's rights and signatures in 20261219500000_cs11_action_log_rights).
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
  'contract_signature', // CS-11 ContractSignature (a rights-holder signing a contract on a shared title)
  'rights_agreement_updated', // CS-11 GroupEvent rights_changed (new terms, a new version)
  'rights_consented', // CS-11 GroupEvent rights_consented
  'article_action', // AD-8 ArticleEvent
  'support_ticket_action', // AD-14 SupportTicketEvent
  'message_oversight_view', // AD-11 staff read of someone's conversations, recorded by the endpoint (fail-closed)
  'subscription_cancel', // MR-4, recorded by SubscriptionsService when the change happened (a bank-confirmed upgrade: by the ledger)
  'subscription_change',
  'subscription_resume',
  'refund_requested', // MR-7, recorded by RefundsService when the payer asks
  // AD-12: the admin's financial actions, mirrored from FinanceAudit by a trigger (migration 20261218234000)
  'refund_issued',
  'refund_request_approved',
  'refund_request_denied',
  'payout_frozen',
  'payout_unfrozen',
  'balance_adjusted',
  'dispute_updated',
  'subscription_cancelled_by_staff',
  'admin_export', // AD-1: CSV export from a back-office list, recorded before streaming (fail-closed)
  'finance_view', // AD-12: an admin read of one person's financial data, recorded by the endpoint (fail-closed)
  'house_name_decided', // Task 35: an admin validated or refused a house name change, in the decision's transaction
  'admin_view_as_start', // Task 25: an admin starts viewing the site as an account (read-only), recorded before the mode exists (fail-closed)
  'admin_view_as_end', // Task 25: that mode ends (« Quitter », logout, 60-minute expiry, or the admin lost the role); metadata.reason says which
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
  contract_signature: "Signature d'un contrat",
  rights_agreement_updated: 'Droits & licence modifiés',
  rights_consented: 'Droits & licence acceptés',
  article_action: "Gestion d'un article",
  support_ticket_action: "Suivi d'un ticket d'assistance",
  message_oversight_view: 'Messages consultés (modération)',
  subscription_cancel: 'Soutien résilié',
  subscription_change: 'Palier de soutien modifié',
  subscription_resume: 'Soutien réactivé',
  refund_requested: 'Remboursement demandé',
  refund_issued: 'Remboursement émis',
  refund_request_approved: 'Demande de remboursement approuvée',
  refund_request_denied: 'Demande de remboursement refusée',
  payout_frozen: 'Versements gelés',
  payout_unfrozen: 'Versements réactivés',
  balance_adjusted: 'Solde ajusté',
  dispute_updated: 'Litige mis à jour',
  subscription_cancelled_by_staff: "Abonnement résilié par l'équipe",
  admin_export: 'Export de données',
  finance_view: 'Données financières consultées',
  house_name_decided: 'Décision sur un nom de maison',
  admin_view_as_start: 'Début de consultation en tant que',
  admin_view_as_end: 'Fin de consultation en tant que',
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
  article: 'Article',
  support_ticket: "Ticket d'assistance",
  conversation: 'Conversation',
  payment: 'Paiement',
  dispute: 'Litige',
  subscription: 'Abonnement',
};

/**
 * The sub-action a mirrored audit record carries (`metadata.action`, or `metadata.kind` for a group change), per
 * action type: the same code means different things in different sources (`reject`, `delete`, `publish`...).
 */
export const ACTION_DETAIL_LABEL: Partial<Record<ActionType, Record<string, string>>> = {
  report_action: {
    claim: 'Prise en charge',
    dismiss: 'Rejet',
    resolve: 'Marqué comme traité',
    hide: 'Contenu masqué',
    remove: 'Contenu supprimé',
    restore: 'Contenu rétabli',
    ban: 'Bannissement',
    warn: 'Avertissement',
    suspend: 'Suspension',
  },
  moderation: { hide: 'Contenu masqué', unhide: 'Contenu rétabli', delete: 'Contenu supprimé' },
  contest_action: {
    create: 'Concours créé',
    update: 'Concours modifié',
    publish: 'Concours publié',
    submit: "Concours soumis à l'approbation",
    approve: 'Concours approuvé',
    refuse: 'Concours refusé',
    close: 'Participations closes',
    voting: 'Vote ouvert',
    'add-entry': 'Participation ajoutée',
    accept: 'Participation acceptée',
    reject: 'Participation refusée',
    score: 'Notes attribuées',
    comment: 'Commentaire du jury',
    ranking: 'Classement enregistré',
    results: 'Résultats publiés',
    'reviewer-add': 'Membre du jury ajouté',
    'reviewer-remove': 'Membre du jury retiré',
  },
  group_change: {
    removed: 'Membre retiré',
    left: 'Départ du groupe',
    role_changed: 'Rôle dans le groupe modifié',
    leader_changed: 'Responsabilité modifiée',
    share_changed: 'Part modifiée',
    project_deleted: 'Projet supprimé',
    project_restored: 'Projet restauré',
    proposal_made: 'Proposition de changement',
    proposal_answered: 'Réponse à une proposition',
    proposal_withdrawn: 'Proposition retirée',
    joined: 'Arrivée dans le groupe',
    chapter_unpublished: 'Chapitre dépublié',
  },
  article_action: {
    create: 'Article créé',
    update: 'Article modifié',
    submit: 'Soumis à relecture',
    publish: 'Article publié',
    schedule: 'Publication programmée',
    approve: 'Article approuvé',
    reject: 'Article refusé',
    unpublish: 'Article dépublié',
    delete: 'Article supprimé',
  },
  house_name_decided: { approve: 'Nouveau nom validé', refuse: 'Nouveau nom refusé' },
  support_ticket_action: { status: 'Statut modifié', assign: 'Responsable modifié', reply: 'Réponse envoyée', note: 'Note interne ajoutée' },
  // AD-11: by the conversation's type (`metadata.type`); a person's list (target `account`) carries none.
  message_oversight_view: { dm: 'Conversation privée', group: 'Groupe', salon: 'Le Comptoir', list: 'Liste des conversations' },
};

export const ACTION_LOG_PAGE_SIZE = 20;
/** AD-11: a staff read of someone's conversations (`message_oversight_view`) is deleted after this many months (nightly). */
export const MESSAGE_OVERSIGHT_LOG_RETENTION_MONTHS = 12;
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

/** GET /admin/users/:id/action-log (the AD-1 list contract): one person's log, with whose it is. */
export type ActionLogStaffPage = AdminListResponse<UserActionLogItem> & { person: { id: string; displayName: string } };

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
