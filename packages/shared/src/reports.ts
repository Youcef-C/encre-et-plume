// PUB-6 — « Signaler ». MC-10 extends REPORT_TARGET_TYPES with 'message'.
export const REPORT_TARGET_TYPES = ['work', 'illustration', 'comment', 'profile'] as const;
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
