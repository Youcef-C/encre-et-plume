// MC-3 "Proposer une collab" — collaboration invitation contracts (FE + BE agree here).
import type { CreatorRole } from './onboarding.js';
import type { ProjectSummary } from './projects.js';

export type InvitationStatus = 'pending' | 'accepted' | 'declined' | 'expired'; // expired: a join request nobody settled in time
/** 'direct' = Mode A (named recipients) · 'join' = Mode B, « Rejoindre ce projet »: the whole team is told and
 *  every leader (owner, leaders, co-leaders) decides; one declining closes it (CS-10). */
export type InvitationKind = 'direct' | 'join';

export const INVITATION_MESSAGE_MAX = 1000;
export const INVITATIONS_PAGE_SIZE = 20;
export const INVITATIONS_MAX_PAGE_SIZE = 50;
export const INVITATION_MAX_RECIPIENTS = 20;
/** Mode B rate limits: join requests per person per day, and per person and project over 30 days. */
export const JOIN_REQUESTS_PER_DAY = 10;
export const JOIN_REQUESTS_PER_PROJECT = 3;
/** A pending join request expires after this many days, like a CS-10 proposal. */
export const JOIN_REQUEST_TTL_DAYS = 10;

export interface CreateInvitationRequest {
  kind?: InvitationKind; // default 'direct'; 'join' takes `workId` and no recipient (POST answers an InvitationDto)
  workId?: string; // 'join' only: the work whose team the sender asks to join
  toUser?: string; // legacy single-recipient sugar (server normalizes to toUsers)
  toUsers?: string[]; // 1..INVITATION_MAX_RECIPIENTS recipient Account ids
  projectId?: string; // optional; must belong to the sender
  message?: string; // ≤ INVITATION_MESSAGE_MAX; default ''
}

export type InvitationSendStatus = 'sent' | 'duplicate' | 'unavailable' | 'self';

export interface InvitationSendResult {
  toUser: string; // recipient Account id (FE maps id → name locally)
  status: InvitationSendStatus;
  invitation: InvitationDto | null; // non-null iff status === 'sent'
}

/** POST /invitations response — always this envelope (single recipient included). */
export interface CreateInvitationsResponse {
  results: InvitationSendResult[];
}

export interface InvitationUserRef {
  userId: string;
  name: string;
  slug: string; // /{slug} profile link
  avatarUrl: string | null;
  role: CreatorRole | null; // creatorRoles[0] ?? null
}

export interface InvitationDto {
  id: string;
  kind: InvitationKind;
  from: InvitationUserRef;
  to: InvitationUserRef | null; // null for a join request (the team decides)
  project: ProjectSummary | null;
  message: string;
  status: InvitationStatus;
  createdAt: string; // ISO
  respondedAt: string | null;
  /** join only: the leaders' answers so far (every one of them must accept). */
  decision?: { needed: number; accepted: number; viewerAnswer: 'accepted' | 'declined' | null };
}

export interface InvitationsResponse {
  items: InvitationDto[];
  page: number;
  pageSize: number;
  total: number;
}

export type InvitationDirection = 'sent' | 'received';

export interface RespondInvitationRequest {
  status: 'accepted' | 'declined';
}
