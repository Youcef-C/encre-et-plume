import { Type } from 'class-transformer';
import { ADMIN_BULK_MAX, REPORT_BULK_ACTIONS, SUSPENSION_DURATIONS, type ReportBulkAction } from '@encre-et-plume/shared';
import { ArrayMaxSize, ArrayMinSize, IsIn, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import {
  REPORT_ACTIONS,
  REPORT_NOTE_MAX,
  type ReportAction,
  type ReportActionRequest,
} from '@encre-et-plume/shared';

export class ReportActionDto implements ReportActionRequest {
  @IsIn(REPORT_ACTIONS)
  action!: ReportAction;

  @IsOptional()
  @IsString()
  @MaxLength(REPORT_NOTE_MAX)
  note?: string;

  @IsOptional()
  @IsInt()
  @IsIn(SUSPENSION_DURATIONS)
  durationHours?: number;
}

export class BulkReportsDto {
  @IsIn(REPORT_BULK_ACTIONS)
  action!: ReportBulkAction;

  @IsString()
  @MaxLength(REPORT_NOTE_MAX)
  note!: string;

  @ArrayMinSize(1)
  @ArrayMaxSize(ADMIN_BULK_MAX)
  @IsUUID('all', { each: true })
  ids!: string[];
}
