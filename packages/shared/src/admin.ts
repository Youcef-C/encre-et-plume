// AD-1: admin console contracts (user list + role change). Roles are the F-2 `UserRole` values.
import type { UserRole } from './auth.js';

export interface AdminUser {
  id: string;
  displayName: string;
  email: string;
  role: UserRole;
  slug: string;
  createdAt: string;
}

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
