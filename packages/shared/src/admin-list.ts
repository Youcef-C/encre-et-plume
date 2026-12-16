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
