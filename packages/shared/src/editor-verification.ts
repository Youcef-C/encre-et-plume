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
