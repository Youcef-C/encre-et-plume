// AD-1: admin console contracts (user list + role change). Roles are the F-2 `UserRole` values.
import type { UserRole } from './auth.js';

export interface AdminUser {
  id: string;
  displayName: string;
  email: string;
  role: UserRole;
  slug: string;
  createdAt: string;
  /** AD-6 */
  status: AdminUserStatus;
  /** AD-6: the active ban's reason, null when active. */
  banReason: string | null;
  bannedAt: string | null;
  /** AD-13: end of the active suspension, null when none. */
  suspendedUntil: string | null;
}

export const ADMIN_USER_STATUSES = ['active', 'warned', 'suspended', 'banned'] as const;
export type AdminUserStatus = (typeof ADMIN_USER_STATUSES)[number];
export const ADMIN_USER_STATUS_LABEL: Record<AdminUserStatus, string> = { active: 'Actif', warned: 'Averti', suspended: 'Suspendu', banned: 'Banni' };

export interface AdminUsersResponse {
  items: AdminUser[];
  page: number;
  pageSize: number;
  total: number;
}

export const ADMIN_USERS_PAGE_SIZE = 20;

export interface ChangeRoleRequest {
  role: UserRole;
  reason?: string;
}

// AD-6: ban. Permanent until lifted (the sanction record keeps endsAt for AD-13's graduated sanctions).
export const BAN_CONTEXTS = ['profil', 'oeuvre', 'illustration'] as const;
export type BanContext = (typeof BAN_CONTEXTS)[number];
export const BAN_REASON_MAX = 1000;

export interface BanRequest {
  reason: string;
  sourceContext?: BanContext;
  sourceId?: string;
  /** Explicit elevation: required to ban another admin. */
  confirmAdmin?: boolean;
}

export interface UnbanRequest {
  reason?: string;
}
