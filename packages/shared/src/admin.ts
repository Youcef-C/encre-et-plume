// AD-1: admin console contracts (user list + role change). Roles are the F-2 `UserRole` values.
import type { UserRole } from './auth.js';
import type { AdminListResponse } from './admin-list.js';

export interface AdminUserRow {
  id: string;
  displayName: string;
  email: string;
  role: UserRole;
  slug: string;
  avatarUrl: string | null;
  createdAt: string;
  /** AD-6 */
  status: AdminUserStatus;
  emailVerified: boolean;
  /** Admin-set verified flag of publishers (AD-3). */
  publisherVerified: boolean;
  /** Published works with an active credit. */
  worksPublished: number;
  /** Open reports received (profile, authored comments/reviews/messages, credited works and illustrations). */
  reportsOpen: number;
  /** Active sanctions (a ban, a running suspension, an unacknowledged warning). */
  sanctionTypes: ('warning' | 'suspension' | 'ban')[];
  /** AD-6: the active ban's reason, null when active. */
  banReason: string | null;
  bannedAt: string | null;
  /** AD-13: end of the active suspension, null when none. */
  suspendedUntil: string | null;
}

/** GET /admin/users/:id (AD-1): the user page. `works` and `projects` hold at most 50 each, newest first. */
export interface AdminUserDetail extends AdminUserRow {
  emailVerifiedAt: string | null;
  activeSanctions: { id: string; type: 'warning' | 'suspension' | 'ban'; reason: string; endsAt: string | null }[];
  counts: { worksPublished: number; projects: number; followers: number; reportsFiled: number; reportsReceived: number; sanctions: number };
  works: { id: string; title: string; slug: string; publishedAt: string | null }[];
  projects: { id: string; title: string; slug: string | null }[];
}

export const ADMIN_USER_STATUSES = ['active', 'warned', 'suspended', 'banned'] as const;
export type AdminUserStatus = (typeof ADMIN_USER_STATUSES)[number];
export const ADMIN_USER_STATUS_LABEL: Record<AdminUserStatus, string> = { active: 'Actif', warned: 'Averti', suspended: 'Suspendu', banned: 'Banni' };

export type AdminUsersResponse = AdminListResponse<AdminUserRow>;

/** POST /admin/users/bulk (AD-6). `reason` is required unless action=role; `role` never grants admin. */
export const BULK_USER_ACTIONS = ['role', 'warn', 'suspend', 'ban', 'lift'] as const;
export type BulkUserAction = (typeof BULK_USER_ACTIONS)[number];
export const BULK_USER_ROLES = ['utilisateur', 'editor', 'maintainer'] as const satisfies readonly UserRole[];
export interface BulkUsersRequest {
  ids: string[];
  action: BulkUserAction;
  role?: (typeof BULK_USER_ROLES)[number];
  reason?: string;
  /** Required for suspend: one of SUSPENSION_DURATIONS. */
  durationHours?: number;
  /** Required for lift. */
  liftType?: 'warning' | 'suspension' | 'ban';
}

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
