import type { ModerationStatus } from './moderation.js';
import type { AdminListResponse } from './admin-list.js';
// PUB-6 — « Signaler ». MC-10 adds 'message' (a private message, read by staff through AD-11).
export const REPORT_TARGET_TYPES = ['work', 'illustration', 'comment', 'profile', 'review', 'message'] as const;
export type ReportTargetType = (typeof REPORT_TARGET_TYPES)[number];

export const REPORT_REASONS = ['spam', 'contenu_sensible', 'usurpation', 'autre'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export const REPORT_REASON_LABEL: Record<ReportReason, string> = {
  spam: 'Spam',
  contenu_sensible: 'Contenu sensible',
  usurpation: 'Usurpation',
  autre: 'Autre',
};

export const REPORT_DETAILS_MAX = 1000;

export type ReportStatus = 'queued' | 'reviewing' | 'resolved' | 'dismissed';

/** POST /reports body. */
export interface CreateReportRequest {
  targetType: ReportTargetType;
  targetId: string;
  reason: ReportReason;
  details?: string;
}

/** POST /reports response. Re-reporting a target with an open report returns that report and its current status. */
export interface CreateReportResponse {
  reportId: string;
  status: ReportStatus;
}

// ── AD-2 « Signalements » (staff queue) ───────────────────────────────────────
/** Queue filter: à traiter = queued, en cours = reviewing, résolu = resolved or dismissed. */
export const ADMIN_REPORT_FILTERS = ['a_traiter', 'en_cours', 'resolu'] as const;
export type AdminReportFilter = (typeof ADMIN_REPORT_FILTERS)[number];
export const ADMIN_REPORT_FILTER_LABEL: Record<AdminReportFilter, string> = {
  a_traiter: 'à traiter',
  en_cours: 'en cours',
  resolu: 'résolu',
};
export const ADMIN_REPORT_FILTER_STATUSES: Record<AdminReportFilter, ReportStatus[]> = {
  a_traiter: ['queued'],
  en_cours: ['reviewing'],
  resolu: ['resolved', 'dismissed'],
};

export const REPORT_TARGET_LABEL: Record<ReportTargetType, string> = {
  work: 'Œuvre',
  illustration: 'Illustration',
  comment: 'Commentaire',
  profile: 'Profil',
  review: 'Avis',
  message: 'Message',
};

/**
 * claim = « Prendre en charge », dismiss = « Rejeter », resolve = « Marquer comme traité » (note required).
 * AD-5, comment and review targets only: hide = « Masquer le contenu » and remove = « Supprimer le contenu »
 * (both close the report, note required), restore = « Rétablir le contenu » (any status, report unchanged).
 * AD-6: ban = « Bannir ce compte » (any target with a single author, admin only, closes the report, the note is the ban reason).
 * AD-13: warn = « Avertir » and suspend = « Suspendre » (+ durationHours) issue the lower levels the same way (admin or maintainer).
 */
export const REPORT_ACTIONS = ['claim', 'dismiss', 'resolve', 'hide', 'remove', 'restore', 'ban', 'warn', 'suspend'] as const;
export type ReportAction = (typeof REPORT_ACTIONS)[number];
export const REPORT_NOTE_MAX = 1000;

export interface AdminReportItem {
  id: string;
  targetType: ReportTargetType;
  targetTitle: string | null;
  targetOwnerName: string | null;
  reason: ReportReason;
  status: ReportStatus;
  createdAt: string;
}
export type AdminReportsResponse = AdminListResponse<AdminReportItem>;
/** POST /admin/reports/bulk: the decisions that need no per-report choice; the note is required. */
export const REPORT_BULK_ACTIONS = ['dismiss', 'resolve'] as const;
export type ReportBulkAction = (typeof REPORT_BULK_ACTIONS)[number];
export type AdminReportCounts = Record<AdminReportFilter, number>;

export interface AdminReportHistoryEntry {
  id: string;
  action: ReportAction;
  note: string | null;
  actorName: string | null;
  createdAt: string;
}
export interface AdminReportDetail extends AdminReportItem {
  targetId: string;
  /** Web path of the target (null when unknown). */
  targetPath: string | null;
  details: string | null;
  reporterName: string | null;
  resolvedByName: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  /** AD-5: current state of a reported comment or review (null for other targets, or when it is gone). */
  targetStatus: ModerationStatus | null;
  /** AD-6: null = no single author to ban from this report, else whether that author is banned already. */
  targetBanned: boolean | null;
  history: AdminReportHistoryEntry[];
}
export interface ReportActionRequest {
  action: ReportAction;
  note?: string;
  /** AD-13: required for `suspend`. */
  durationHours?: number;
}
