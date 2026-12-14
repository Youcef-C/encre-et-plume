import { Type } from 'class-transformer';
import { SUSPENSION_DURATIONS } from '@encre-et-plume/shared';
import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import {
  ADMIN_REPORT_FILTERS,
  REPORT_ACTIONS,
  REPORT_NOTE_MAX,
  type AdminReportFilter,
  type ReportAction,
  type ReportActionRequest,
} from '@encre-et-plume/shared';

export class ListReportsQueryDto {
  @IsOptional()
  @IsIn(ADMIN_REPORT_FILTERS)
  status: AdminReportFilter = 'a_traiter';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;
}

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
