// AD-5 — hide, delete or restore a comment or a review (PATCH /comments/:id, PATCH /reviews/:id).
export const MODERATION_ACTIONS = ['hide', 'unhide', 'delete'] as const;
export type ModerationAction = (typeof MODERATION_ACTIONS)[number];
export type ModerationStatus = 'visible' | 'hidden' | 'deleted';

export interface ModerationRequest {
  action: ModerationAction;
}
export interface ModerationResponse {
  id: string;
  status: ModerationStatus;
}
