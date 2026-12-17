export const ADMIN_LIST_SIZES = [25, 50, 100] as const;
export type AdminListSize = (typeof ADMIN_LIST_SIZES)[number];
export type SortDir = 'asc' | 'desc';

export interface AdminListResponse<T> {
  items: T[];
  total: number;
  page: number;
  size: AdminListSize;
}

export interface AdminBulkResult {
  done: number;
  failed: { id: string; reason: string }[];
}

export const ADMIN_BULK_MAX = 100;
/** The one reason a bulk sanction shares across its rows. */
export const ADMIN_BULK_REASON_MIN = 3;
export const ADMIN_BULK_REASON_MAX = 500;
export const CSV_EXPORT_MAX_ROWS = 100_000;

/** GET admin/overview: the queues waiting for staff. `null` = admin-only, withheld from a maintainer. */
export interface AdminOverview {
  reportsToHandle: number;
  ticketsOpen: number;
  appealsPending: number;
  contestsPending: number;
  articlesPending: number;
  editorsPending: number | null;
  failedJobs: number | null;
  refundRequests: number | null;
  disputes: number | null;
}
