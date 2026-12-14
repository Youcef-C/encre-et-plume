// AD-13: graduated sanctions and appeals. `Sanction.type` is the level.
export const SANCTION_LEVELS = ['warning', 'suspension', 'ban'] as const;
export type SanctionLevel = (typeof SANCTION_LEVELS)[number];
export const SANCTION_LEVEL_LABEL: Record<SanctionLevel, string> = {
  warning: 'Avertissement',
  suspension: 'Suspension temporaire',
  ban: 'Bannissement définitif',
};

/** Suspension lengths in hours: 24 h, 7 j, 30 j. */
export const SUSPENSION_DURATIONS = [24, 168, 720] as const;
export const SUSPENSION_DURATION_LABEL: Record<number, string> = { 24: '24 h', 168: '7 j', 720: '30 j' };

export const SANCTION_REASON_MAX = 1000;
export const APPEAL_MESSAGE_MAX = 2000;
export const APPEAL_NOTE_MAX = 1000;

export const APPEAL_STATUSES = ['pending', 'upheld', 'reduced', 'lifted'] as const;
export type AppealStatus = (typeof APPEAL_STATUSES)[number];
export const APPEAL_STATUS_LABEL: Record<AppealStatus, string> = {
  pending: 'En cours d’examen',
  upheld: 'Sanction maintenue',
  reduced: 'Sanction réduite',
  lifted: 'Sanction levée',
};
/** What staff can decide (pending is the initial state). */
export const APPEAL_DECISIONS = ['upheld', 'reduced', 'lifted'] as const;
export type AppealDecision = (typeof APPEAL_DECISIONS)[number];

export interface IssueSanctionRequest {
  level: SanctionLevel;
  reason: string;
  /** Required for a suspension: one of SUSPENSION_DURATIONS. */
  durationHours?: number;
  sourceContext?: 'profil' | 'oeuvre' | 'illustration';
  sourceId?: string;
  /** Explicit elevation: required to ban another admin. */
  confirmAdmin?: boolean;
}
export interface LiftSanctionRequest {
  reason: string;
}
export interface DecideAppealRequest {
  status: AppealDecision;
  decisionNote: string;
  /** `reduced` only: the new total length of the suspension (shorter than the current one). */
  durationHours?: number;
}
export interface FileAppealRequest {
  message: string;
}
export interface FileAppealByTokenRequest extends FileAppealRequest {
  token: string;
}

export interface AppealDto {
  id: string;
  status: AppealStatus;
  message: string;
  decisionNote: string | null;
  decidedAt: string | null;
  createdAt: string;
}

/** A sanction as its owner sees it (and as staff see it in the history). */
export interface SanctionDto {
  id: string;
  level: SanctionLevel;
  reason: string;
  startsAt: string;
  endsAt: string | null;
  /** Not lifted and not ended: restricts now (a warning is active until lifted). */
  active: boolean;
  liftedAt: string | null;
  liftReason: string | null;
  /** Warnings only: the person pressed « J'ai compris ». */
  acknowledgedAt: string | null;
  appeal: AppealDto | null;
}
export interface MySanctionsResponse {
  items: SanctionDto[];
}

/** GET /appeals/sanction?token= : what a banned person (no session) sees. */
export interface AppealByTokenResponse {
  sanction: SanctionDto;
}

export interface AdminSanctionDto extends SanctionDto {
  actorName: string | null;
  liftedByName: string | null;
}
export interface AdminSanctionsResponse {
  items: AdminSanctionDto[];
}

export interface AdminAppealItem {
  id: string;
  status: AppealStatus;
  message: string;
  createdAt: string;
  decisionNote: string | null;
  decidedAt: string | null;
  decidedByName: string | null;
  userId: string | null;
  userName: string | null;
  sanction: { id: string; level: SanctionLevel; reason: string; startsAt: string; endsAt: string | null; active: boolean };
}
export interface AdminAppealsResponse {
  items: AdminAppealItem[];
  page: number;
  pageSize: number;
  total: number;
}
export const ADMIN_APPEALS_PAGE_SIZE = 20;
