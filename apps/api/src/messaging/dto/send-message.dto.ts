import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { MESSAGE_MAX_ATTACHMENTS, MESSAGE_MAX_LENGTH, SHARE_TARGET_TYPES, type ShareTargetType } from '@encre-et-plume/shared';

class AttachmentRefDto {
  @IsString()
  @IsNotEmpty()
  mediaId!: string;
}

class ShareRefDto {
  @IsIn(SHARE_TARGET_TYPES as unknown as string[])
  targetType!: ShareTargetType;

  @IsUUID()
  targetId!: string;
}

/**
 * POST /conversations/:id/messages body. Boundary validation only — the "body non-empty OR ≥1
 * attachment" rule and attachment ownership/readiness checks live in MessagesService (unit-tested +
 * defense-in-depth against a caller that skips the pipe).
 */
export class SendMessageDto {
  @IsOptional()
  @IsString()
  @MaxLength(MESSAGE_MAX_LENGTH)
  body?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MESSAGE_MAX_ATTACHMENTS)
  @ValidateNested({ each: true })
  @Type(() => AttachmentRefDto)
  attachments?: AttachmentRefDto[];

  /** MC-15: quote a message of the SAME conversation — cross-conversation targets are a 400. */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  replyToId?: string;

  /** PUB-5: DM share reference; the service checks the target is public. */
  @IsOptional()
  @ValidateNested()
  @Type(() => ShareRefDto)
  share?: ShareRefDto;
}
