// PUB-2 — comments on works, chapters and illustrations.
export const COMMENT_TARGET_TYPES = ['work', 'chapter', 'illustration'] as const;
export type CommentTargetType = (typeof COMMENT_TARGET_TYPES)[number];

export const COMMENT_MAX = 2000;
export const COMMENTS_PAGE_SIZE = 20;

export type CommentStatus = 'visible' | 'hidden' | 'deleted';

export interface CommentDto {
  id: string;
  authorId: string;
  authorName: string;
  authorSlug: string;
  authorAvatar: string | null;
  /** Empty when `hidden` (the text of a hidden comment never leaves the server). */
  body: string;
  hidden: boolean;
  /** AD-5: the viewer may restore this hidden item (server-computed: staff always, an owner unless staff moderated it). */
  canRestore?: boolean;
  heartCount: number;
  viewerHearted: boolean;
  createdAt: string;
  replies: CommentDto[];
  /**
   * F-14: the author erased the account and others replied under this comment. A « Commentaire supprimé »
   * placeholder that keeps the thread: no author, no body, nothing to act on.
   */
  deleted?: boolean;
}

/** GET /comments. `total` counts every comment and reply on the target that is not deleted. */
export interface CommentsResponse {
  items: CommentDto[];
  total: number;
  nextCursor: string | null;
  /** False when the chapter owner turned comments off: the thread stays readable, the composer goes. */
  allowComments: boolean;
  /** AD-5: the viewer is staff or an owner of the work, so per-item moderation controls show. */
  canModerate: boolean;
}

export interface CreateCommentRequest {
  targetType: CommentTargetType;
  targetId: string;
  body: string;
  parentId?: string;
}

export interface CommentHeartResponse {
  heartCount: number;
  viewerHearted: boolean;
}
