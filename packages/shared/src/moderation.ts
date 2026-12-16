import type { AdminListResponse } from './admin-list.js';
// AD-5 — hide, delete or restore a comment or a review (PATCH /comments/:id, PATCH /reviews/:id).
export const MODERATION_ACTIONS = ['hide', 'unhide', 'delete'] as const;
export type ModerationAction = (typeof MODERATION_ACTIONS)[number];
export type ModerationStatus = 'visible' | 'hidden' | 'deleted';

export interface ModerationRequest {
  action: ModerationAction;
}
export interface ModerationResponse {
  id: string;
  status: ModerationStatus;
}

// AD-4 — content moderation of works and illustrations: the admin bar on the work page and the
// illustration viewer (PATCH /admin/content/:type/:id/status) and the « Contenus » console (GET /admin/content).
export const CONTENT_TYPES = ['work', 'illustration'] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];

/** revoke = hidden from every public read (reversible, nothing deleted); restore = visible again. */
export const CONTENT_STATUS_ACTIONS = ['revoke', 'restore'] as const;
export type ContentStatusAction = (typeof CONTENT_STATUS_ACTIONS)[number];
export const CONTENT_MOTIF_MAX = 1000;

export interface ContentStatusRequest {
  action: ContentStatusAction;
  /** Required on revoke: sent to the creators. */
  motif?: string;
}

/** The notice on a revoked work or illustration, served to its creators and the staff only. */
export interface ContentModeration {
  motif: string | null;
  /** ISO 8601, when it was revoked; null when the history holds no revoke (the stored status still decides). */
  at: string | null;
}

export interface ContentStatusResponse {
  id: string;
  type: ContentType;
  /** null once restored. */
  moderation: ContentModeration | null;
}

/** Listing filter: everything, public without open report, public with open reports, revoked. */
export const CONTENT_VISIBILITY_FILTERS = ['tous', 'visible', 'signale', 'masque'] as const;
export type ContentVisibilityFilter = (typeof CONTENT_VISIBILITY_FILTERS)[number];
export const CONTENT_VISIBILITY_LABEL: Record<ContentVisibilityFilter, string> = { tous: 'Tous', visible: 'Visible', signale: 'Signalé', masque: 'Masqué' };
export type ContentState = Exclude<ContentVisibilityFilter, 'tous'>;

export interface AdminContentItem {
  id: string;
  type: ContentType;
  title: string;
  /** Web path of the content page. */
  path: string;
  cover: string | null;
  /** Credited names, in credit order. */
  creatorNames: string[];
  /** ISO 8601 publication date. */
  publishedAt: string | null;
  state: ContentState;
  openReports: number;
  moderation: ContentModeration | null;
}
export type AdminContentResponse = AdminListResponse<AdminContentItem>;
/** POST /admin/content/bulk: hidden = revoke, visible = restore; the reason is required. */
export const CONTENT_BULK_STATUSES = ['hidden', 'visible'] as const;
export type ContentBulkStatus = (typeof CONTENT_BULK_STATUSES)[number];
