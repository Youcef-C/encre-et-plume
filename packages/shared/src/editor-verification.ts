// PE-1: an unverified editor asks for verification; AD-3's admin queue lists and decides on these rows.
export const EDITOR_VERIFICATION_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type EditorVerificationStatus = (typeof EDITOR_VERIFICATION_STATUSES)[number];

export interface EditorVerificationRequestDto {
  id: string;
  houseName: string;
  website: string | null;
  message: string | null;
  status: EditorVerificationStatus;
  createdAt: string;
  decidedAt: string | null;
  decisionNote: string | null;
}

/** `GET /editeur/access`: the editor's own verified flag (from the DB) and their latest request. */
export interface EditorAccessDto {
  verified: boolean;
  request: EditorVerificationRequestDto | null;
}

export interface CreateEditorVerificationRequest {
  houseName: string;
  website?: string;
  message?: string;
}

// AD-3: the admin queue over those requests. `id` is the REQUEST id (an account may have several rows).
export const EDITOR_VERIFICATION_STATUS_LABEL: Record<EditorVerificationStatus, string> = {
  pending: 'En attente',
  approved: 'Vérifié',
  rejected: 'Rejeté',
};
export const EDITOR_DECISIONS = ['verify', 'reject'] as const;
export type EditorDecision = (typeof EDITOR_DECISIONS)[number];
export const EDITOR_DECISION_REASON_MAX = 500;

export interface AdminEditorAccountItem {
  id: string;
  accountId: string;
  accountName: string;
  accountEmail: string;
  houseName: string;
  website: string | null;
  message: string | null;
  status: EditorVerificationStatus;
  createdAt: string;
  decidedAt: string | null;
  decidedByName: string | null;
  decisionNote: string | null;
  /** Task 35: on an approved row, the name change the publisher asked for (null when none). */
  pendingHouseName: string | null;
}


export interface AdminEditorAccountCounts {
  pending: number;
  /** Task 35: house name changes waiting for an admin. */
  pendingNames: number;
}

export interface EditorDecisionRequest {
  decision: EditorDecision;
  reason?: string;
}

/** Task 26: `POST /admin/editor-accounts`, an admin adds a publisher account for an existing member (or unverified editor). */
export interface AddEditorAccountRequest {
  accountId: string;
  houseName: string;
  website?: string;
  note?: string;
}

// Task 35 « Ma maison »: a verified publisher's house. Website, description and logo save directly; a name change
// waits for an admin (`pendingName`).
export const HOUSE_NAME_MAX = 120;
export const HOUSE_WEBSITE_MAX = 300;
export const HOUSE_DESCRIPTION_MAX = 600;

export interface PublisherHouseDto {
  name: string;
  website: string | null;
  description: string | null;
  logoUrl: string | null;
  pendingName: string | null;
  pendingNameAt: string | null;
}

/** `GET /editeur/house` and every house write: null for an admin, who has no house. */
export interface PublisherHouseResponse {
  house: PublisherHouseDto | null;
}

/** `PUT /editeur/house`: an absent key is left as is, null clears it; `logoMediaId` is a ready `house_logo` media of yours. */
export interface UpdatePublisherHouseRequest {
  website?: string | null;
  description?: string | null;
  logoMediaId?: string | null;
}

/** `POST /editeur/house/name-change`. */
export interface HouseNameChangeRequest {
  name: string;
}

export const HOUSE_NAME_DECISIONS = ['approve', 'refuse'] as const;
export type HouseNameDecision = (typeof HOUSE_NAME_DECISIONS)[number];

/** `POST /admin/editor-accounts/:accountId/house-name/decision`: `name` is the requested name the admin saw (a changed one is a 409). */
export interface HouseNameDecisionRequest {
  decision: HouseNameDecision;
  name: string;
  reason?: string;
}
