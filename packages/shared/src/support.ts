// F-21: Support & contact — shared contracts.

export const SUPPORT_CATEGORIES = ['general', 'account', 'bug', 'other'] as const;
export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number];

/** French labels, verbatim from the story — the FE renders these in OnBrandSelect. */
export const SUPPORT_CATEGORY_LABELS: Record<SupportCategory, string> = {
  general: 'Question générale',
  account: 'Problème de compte',
  bug: 'Signaler un bug',
  other: 'Autre',
};

/** Technical context auto-captured in "Signaler un bug" mode (each field user-removable). */
export interface SupportTicketContext {
  url?: string;
  userAgent?: string;
  /** F-9 correlation id from the last API response's x-request-id header. */
  requestId?: string;
}

export interface CreateSupportTicketRequest {
  category: SupportCategory;
  name: string;
  email: string;
  message: string;
  context?: SupportTicketContext;
  /** Honeypot — real users never fill it; bots do. Omit or empty. */
  website?: string;
}

export interface CreateSupportTicketResponse {
  ok: true;
}

// AD-14: staff triage of the tickets above.
export const SUPPORT_STATUSES = ['new', 'open', 'resolved'] as const;
export type SupportStatus = (typeof SUPPORT_STATUSES)[number];
export const SUPPORT_STATUS_LABELS: Record<SupportStatus, string> = { new: 'Nouveau', open: 'Ouvert', resolved: 'Résolu' };
/** List filter: the default view is the tickets still to handle (new + open). */
export const SUPPORT_TICKET_FILTERS = ['active', ...SUPPORT_STATUSES] as const;
export type SupportTicketFilter = (typeof SUPPORT_TICKET_FILTERS)[number];
export const SUPPORT_TICKET_FILTER_LABELS: Record<SupportTicketFilter, string> = { active: 'À traiter', ...SUPPORT_STATUS_LABELS };
export const SUPPORT_TEXT_MAX = 5000;
/** Allowed moves: Nouveau to Ouvert to Résolu; a Résolu ticket can be re-opened, nothing goes back to Nouveau. */
export const SUPPORT_TRANSITIONS: Record<SupportStatus, readonly SupportStatus[]> = { new: ['open'], open: ['resolved'], resolved: ['open'] };
/** RGPD retention (F-25 sweep): a resolved ticket from a visitor (no account, so no erasure request can reach it) is deleted after this. */
export const SUPPORT_ANON_RETENTION_MONTHS = 12;

export interface AdminSupportTicketItem {
  id: string;
  category: SupportCategory;
  subject: string; // the first line of the message, trimmed
  name: string;
  status: SupportStatus;
  assigneeName: string | null;
  createdAt: string;
}
export interface AdminSupportTicketsResponse {
  items: AdminSupportTicketItem[];
  page: number;
  pageSize: number;
  total: number;
}

export type SupportEventKind = 'status' | 'assign' | 'reply' | 'note';
export interface SupportTicketEventDto {
  id: string;
  kind: SupportEventKind;
  body: string | null;
  detail: Record<string, unknown> | null;
  actorName: string | null;
  createdAt: string;
}
export interface AdminSupportTicketDetail extends AdminSupportTicketItem {
  email: string;
  message: string;
  context: SupportTicketContext | null;
  /** The sender's profile slug when the ticket was sent signed in and the account still exists. */
  accountSlug: string | null;
  assigneeId: string | null;
  events: SupportTicketEventDto[];
}
export interface UpdateSupportTicketRequest {
  status?: SupportStatus;
  /** What the panel showed: a change made from a stale view answers 409. Required with `status`. */
  expectedStatus?: SupportStatus;
  /** A staff account id, or null to unassign. */
  assigneeId?: string | null;
  /** The assignee the panel showed (null = nobody). Required with `assigneeId`. */
  expectedAssigneeId?: string | null;
}
export interface SupportTicketTextRequest {
  body: string;
}
