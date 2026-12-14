import { IsBoolean, IsIn, IsInt, IsNumberString, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import {
  APPEAL_DECISIONS,
  APPEAL_MESSAGE_MAX,
  APPEAL_NOTE_MAX,
  APPEAL_STATUSES,
  BAN_CONTEXTS,
  SANCTION_LEVELS,
  SANCTION_REASON_MAX,
  SUSPENSION_DURATIONS,
  type AppealDecision,
  type AppealStatus,
  type BanContext,
  type DecideAppealRequest,
  type FileAppealByTokenRequest,
  type FileAppealRequest,
  type IssueSanctionRequest,
  type LiftSanctionRequest,
  type SanctionLevel,
} from '@encre-et-plume/shared';

export class IssueSanctionDto implements IssueSanctionRequest {
  @IsIn(SANCTION_LEVELS)
  level!: SanctionLevel;

  @IsString()
  @MinLength(1)
  @MaxLength(SANCTION_REASON_MAX)
  reason!: string;

  @IsOptional()
  @IsInt()
  @IsIn(SUSPENSION_DURATIONS)
  durationHours?: number;

  @IsOptional()
  @IsIn(BAN_CONTEXTS)
  sourceContext?: BanContext;

  @IsOptional()
  @IsUUID()
  sourceId?: string;

  @IsOptional()
  @IsBoolean()
  confirmAdmin?: boolean;
}

export class LiftSanctionDto implements LiftSanctionRequest {
  @IsString()
  @MinLength(1)
  @MaxLength(SANCTION_REASON_MAX)
  reason!: string;
}

export class DecideAppealDto implements DecideAppealRequest {
  @IsIn(APPEAL_DECISIONS)
  status!: AppealDecision;

  @IsString()
  @MinLength(1)
  @MaxLength(APPEAL_NOTE_MAX)
  decisionNote!: string;

  @IsOptional()
  @IsInt()
  @IsIn(SUSPENSION_DURATIONS)
  durationHours?: number;
}

export class FileAppealDto implements FileAppealRequest {
  @IsString()
  @MinLength(1)
  @MaxLength(APPEAL_MESSAGE_MAX)
  message!: string;
}

export class FileAppealByTokenDto extends FileAppealDto implements FileAppealByTokenRequest {
  @IsString()
  @MaxLength(2000)
  token!: string;
}

export class AppealLookupDto {
  @IsString()
  @MaxLength(2000)
  token!: string;
}

export class ListAppealsQueryDto {
  @IsOptional()
  @IsIn([...APPEAL_STATUSES, 'all'])
  status?: AppealStatus | 'all';

  @IsOptional()
  @IsNumberString()
  @Matches(/^\d{1,6}$/)
  page?: string;
}
