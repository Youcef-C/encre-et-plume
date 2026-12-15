import type { RightsClause, RightsOwnershipModel } from './rights.js';
// CS-10 — co-author permissions & revenue split ("Gérer le groupe") contracts (FE + BE agree here).
// The group model lives on the EXISTING membership row (`WorkCreator`): `groupRole`, `permissions`,
// `sharePct`. No parallel Member model. The permission seam (hasGroupPermission / isGroupLeader /
// getGroupLeaders) is consumed by CS-4 (écriture), CS-5 (corrections) and later CS-6/CS-7/CS-9/CS-16.

export const GROUP_ROLES = ['leader', 'coleader', 'member'] as const;
export type GroupRole = (typeof GROUP_ROLES)[number];
export const GROUP_ROLE_LABELS: Record<GroupRole, string> = {
  leader: 'Responsable de groupe',
  coleader: 'Co-responsable',
  member: 'Membre',
};

export const GROUP_PERMISSIONS = ['ecriture', 'corrections', 'fusion'] as const;
export type GroupPermission = (typeof GROUP_PERMISSIONS)[number];
export const GROUP_PERMISSION_LABELS: Record<GroupPermission, string> = {
  ecriture: 'Écriture',
  corrections: 'Corrections',
  fusion: 'Fusion',
};
export const DEFAULT_MEMBER_PERMISSIONS: readonly GroupPermission[] = ['ecriture', 'corrections'];

/** Studio 5B « Rôle » menu — the craft a member is credited with on THIS work (`WorkCreator.role`).
 *  Wider than the profile vocabulary (CREATOR_ROLES): lettering exists as a project credit only. */
export const PROJECT_CREATOR_ROLES = ['scenariste', 'dessinateur', 'lettreur'] as const;
export type ProjectCreatorRole = (typeof PROJECT_CREATOR_ROLES)[number];

export interface GroupMemberDto {
  id: string; // WorkCreator id — the {id} of PATCH/DELETE /members/{id}
  accountId: string;
  name: string; // Account.displayName
  slug: string | null; // profileSlug (profile link)
  avatar: string | null;
  creatorRole: string; // WorkCreator.role: 'scenariste' | 'dessinateur' | …
  isOwner: boolean;
  groupRole: GroupRole;
  permissions: GroupPermission[]; // stored toggles
  effectivePermissions: GroupPermission[]; // leadership ⇒ all of GROUP_PERMISSIONS
  sharePct: number; // integer 0..100
}

export interface GroupPendingInviteDto {
  invitationId: string;
  name: string;
  avatar: string | null;
  slug: string | null; // profileSlug (profile link)
  /** The credit they would join with — the accept path's rule (first profile craft, else scénariste). */
  creatorRole: string;
  invitedAt: string; // ISO
}

/** The append-only group history (`GroupEvent.kind`): every consequential membership change.
 *  `role_changed` = craft or permission toggles (the « Rôle » menu); `leader_changed` = groupRole. */
export type GroupEventKind =
  | 'removed'
  | 'left'
  | 'role_changed'
  | 'leader_changed'
  | 'share_changed'
  | 'project_deleted'
  | 'project_restored'
  | 'rights_changed' // CS-11: new terms (a new version), every consent reset
  | 'rights_consented' // CS-11: a member accepted the version in force
  | 'chapter_unpublished'; // PUB-1: the leadership took a chapter offline

/** Studio 5B « Activité du groupe » — invitations (sent / accepted / declined) merged with the
 *  group history (removals, departures, role / leadership / share changes). */
export type GroupActivityKind = 'invited' | 'joined' | 'declined' | GroupEventKind;
export const GROUP_ACTIVITY_LIMIT = 20;
export interface GroupActivityItem {
  kind: GroupActivityKind;
  at: string; // ISO
  actorName: string; // who invited · who joined / declined · who made the change
  targetName: string | null; // the invitee (`invited`) · whose membership changed — null when it is the actor's own
  creatorRole: string | null; // invited / joined: the craft · role_changed: the new craft, when it changed
  groupRole?: GroupRole; // leader_changed: the status reached
  permissions?: GroupPermission[]; // role_changed: the toggles held after, when they changed
  share?: { from: number; to: number }; // share_changed, in %
  rightsVersion?: number; // rights_changed / rights_consented: the agreement version
  chapterNumber?: number; // chapter_unpublished
  /** rights_changed: what moved, before → after (from the GroupEvent). */
  rightsChange?: {
    ownership?: { from: RightsOwnershipModel | null; to: RightsOwnershipModel };
    soleOwnerChanged?: boolean;
    granted: RightsClause[];
    withdrawn: RightsClause[];
    notesChanged?: boolean;
  };
}

export interface GroupMembersResponse {
  projectId: string; // the invite modal (MC-3) preselects this project
  // …and labels it with this title: `GET /projects/mine` (the modal's picker source) is
  // owner-scoped, so a co-leader's list never contains the project they are managing here.
  projectTitle: string;
  members: GroupMemberDto[]; // owner first, then WorkCreator.order asc
  pending: GroupPendingInviteDto[]; // pending project invitations — display only
  activity: GroupActivityItem[]; // newest first, at most GROUP_ACTIVITY_LIMIT
  viewer: { memberId: string | null; groupRole: GroupRole | null; canManage: boolean; isLeader: boolean };
  splitTotal: number; // invariant: 100
}

export interface UpdateGroupMemberRequest {
  groupRole?: GroupRole;
  permissions?: GroupPermission[];
  creatorRole?: ProjectCreatorRole;
}

export interface UpdateRevenueSplitRequest {
  shares: { memberId: string; pct: number }[]; // exactly the member set; ints; sum 100
}

/**
 * Leadership implies every permission; a plain member holds only its stored toggles.
 *
 * `permissions` is treated as absent-means-none rather than dereferenced blindly: a caller that loads
 * creator rows with a narrow select would otherwise crash this with a 500 on an authorization path.
 * Failing closed (deny) is the safe direction — and the services assert their select shape in tests, so
 * a genuinely missing select still surfaces loudly there rather than silently denying in production.
 */
export function effectiveGroupPermissions(m: { groupRole?: string; permissions?: string[] }): GroupPermission[] {
  if (m.groupRole === 'leader' || m.groupRole === 'coleader') return [...GROUP_PERMISSIONS];
  const held = m.permissions ?? [];
  return GROUP_PERMISSIONS.filter((p) => held.includes(p));
}
