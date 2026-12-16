import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { ADMIN_BULK_MAX, SUPPORT_BULK_ACTIONS, SUPPORT_STATUSES, SUPPORT_TEXT_MAX } from '@encre-et-plume/shared';
import type { SupportBulkAction, SupportStatus } from '@encre-et-plume/shared';

export class BulkSupportTicketsDto {
  @IsIn(SUPPORT_BULK_ACTIONS)
  action!: SupportBulkAction;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ADMIN_BULK_MAX)
  @IsUUID('all', { each: true })
  ids!: string[];
}

export class UpdateSupportTicketDto {
  @IsOptional()
  @IsIn(SUPPORT_STATUSES)
  status?: SupportStatus;

  @IsOptional()
  @IsIn(SUPPORT_STATUSES)
  expectedStatus?: SupportStatus;

  @IsOptional()
  @IsUUID()
  assigneeId?: string | null;

  @IsOptional()
  @IsUUID()
  expectedAssigneeId?: string | null;
}

export class SupportTicketTextDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(SUPPORT_TEXT_MAX)
  body!: string;
}
