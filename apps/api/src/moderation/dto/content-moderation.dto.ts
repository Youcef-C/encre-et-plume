import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import {
  CONTENT_MOTIF_MAX,
  CONTENT_STATUS_ACTIONS,
  CONTENT_TYPES,
  CONTENT_VISIBILITY_FILTERS,
  type ContentStatusAction,
  type ContentStatusRequest,
  type ContentType,
  type ContentVisibilityFilter,
} from '@encre-et-plume/shared';

export class ListContentQueryDto {
  @IsOptional()
  @IsIn(CONTENT_TYPES)
  type: ContentType = 'work';

  @IsOptional()
  @IsIn(CONTENT_VISIBILITY_FILTERS)
  visibility: ContentVisibilityFilter = 'tous';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;
}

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
