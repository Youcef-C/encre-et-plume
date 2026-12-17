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
}


export interface AdminEditorAccountCounts {
  pending: number;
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
