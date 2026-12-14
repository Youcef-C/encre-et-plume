import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { COMMENT_MAX, MODERATION_ACTIONS, type ModerationAction, type ModerationRequest, COMMENT_TARGET_TYPES, type CommentTargetType, type CreateCommentRequest } from '@encre-et-plume/shared';

export class ListCommentsQueryDto {
  @IsIn(COMMENT_TARGET_TYPES)
  targetType!: CommentTargetType;

  @IsUUID()
  targetId!: string;

  @IsOptional()
  @IsUUID()
  cursor?: string;
}

export class CreateCommentDto implements CreateCommentRequest {
  @IsIn(COMMENT_TARGET_TYPES)
  targetType!: CommentTargetType;

  @IsUUID()
  targetId!: string;

  // Trimmed and checked for emptiness in the service (the pipe does not transform).
  @IsString()
  @MaxLength(COMMENT_MAX)
  body!: string;

  @IsOptional()
  @IsUUID()
  parentId?: string;
}

export class ModerationDto implements ModerationRequest {
  @IsIn(MODERATION_ACTIONS)
  action!: ModerationAction;
}
