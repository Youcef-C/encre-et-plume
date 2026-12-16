import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsIn, IsOptional, IsString, IsUUID, MaxLength, ValidateNested } from 'class-validator';
import {
  CONTENT_MOTIF_MAX,
  CONTENT_STATUS_ACTIONS,
  CONTENT_TYPES,
  ADMIN_BULK_MAX,
  CONTENT_BULK_STATUSES,
  type ContentBulkStatus,
  type ContentStatusAction,
  type ContentStatusRequest,
  type ContentType,
} from '@encre-et-plume/shared';

export class ContentParamsDto {
  @IsIn(CONTENT_TYPES)
  type!: ContentType;

  @IsUUID()
  id!: string;
}

export class ContentStatusDto implements ContentStatusRequest {
  @IsIn(CONTENT_STATUS_ACTIONS)
  action!: ContentStatusAction;

  // Required on revoke: checked (trimmed) in the service.
  @IsOptional()
  @IsString()
  @MaxLength(CONTENT_MOTIF_MAX)
  motif?: string;
}

export class ContentRefDto {
  @IsIn(CONTENT_TYPES)
  type!: ContentType;

  @IsUUID()
  id!: string;
}

export class BulkContentDto {
  @IsIn(CONTENT_BULK_STATUSES)
  status!: ContentBulkStatus;

  @IsString()
  @MaxLength(CONTENT_MOTIF_MAX)
  reason!: string;

  @ArrayMinSize(1)
  @ArrayMaxSize(ADMIN_BULK_MAX)
  @ValidateNested({ each: true })
  @Type(() => ContentRefDto)
  ids!: ContentRefDto[];
}
