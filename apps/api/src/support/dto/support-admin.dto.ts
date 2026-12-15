import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { SUPPORT_CATEGORIES, SUPPORT_STATUSES, SUPPORT_TEXT_MAX, SUPPORT_TICKET_FILTERS } from '@encre-et-plume/shared';
import type { SupportCategory, SupportStatus, SupportTicketFilter } from '@encre-et-plume/shared';

export class ListSupportTicketsQueryDto {
  @IsOptional()
  @IsIn(SUPPORT_TICKET_FILTERS)
  status: SupportTicketFilter = 'active';

  @IsOptional()
  @IsIn(SUPPORT_CATEGORIES)
  category?: SupportCategory;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;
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
