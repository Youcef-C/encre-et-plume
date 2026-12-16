import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import {
  CONTEST_CONTENT_TYPES,
  CONTEST_DESCRIPTION_HTML_MAX,
  CONTEST_RULES_HTML_MAX,
  CONTEST_LENGTH_TYPES,
  CONTEST_LEVELS,
  CONTEST_PARTICIPATIONS,
  CONTEST_REJECTION_MAX,
  CONTEST_STATUS_ACTIONS,
  type AddReviewerRequest,
  type ContestStatusRequest,
  type AddEntryRequest,
  type ContestVotingRequest,
  type CommentEntryRequest,
  type ContestBriefRequest,
  type DecideEntryRequest,
  type RankingRequest,
} from '@encre-et-plume/shared';


export class ContestBriefDto implements ContestBriefRequest {
  @IsString() @MaxLength(120) title!: string;
  @IsString() @MaxLength(200) theme!: string;
  @IsOptional() @IsString() @MaxLength(CONTEST_DESCRIPTION_HTML_MAX) description!: string | null; // sanitized HTML, visible text capped by the service
  @IsOptional() @IsString() @MaxLength(CONTEST_RULES_HTML_MAX) rules!: string | null;
  @IsArray() @ArrayMaxSize(3) @IsIn([...CONTEST_CONTENT_TYPES], { each: true }) contentTypes!: ContestBriefRequest['contentTypes'];
  @IsArray() @ArrayMaxSize(6) @IsIn([...CONTEST_LENGTH_TYPES], { each: true }) lengthTypes!: ContestBriefRequest['lengthTypes'];
  @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) genres!: string[];
  @IsIn([...CONTEST_LEVELS]) level!: ContestBriefRequest['level'];
  @IsIn([...CONTEST_PARTICIPATIONS]) participation!: ContestBriefRequest['participation'];
  @IsOptional() @IsInt() @Min(2) @Max(20) maxTeamSize!: number | null;
  @IsOptional() @IsDateString() startAt!: string | null;
  @IsDateString() deadline!: string;
  @IsOptional() @IsDateString() resultsAt!: string | null;
  @IsInt() @Min(1) @Max(50) winnerCount!: number;
  @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(300, { each: true }) prizes!: string[];
  @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(60, { each: true }) judgingCriteria!: string[];
  @IsInt() @Min(1) @Max(100) scoreScale!: number;
  @IsBoolean() publicVoting!: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(100) publicWeight?: number;
  @IsOptional() @IsBoolean() branded?: boolean;
  @IsOptional() @IsUUID() articleId?: string | null;
}

export class DecideEntryDto implements DecideEntryRequest {
  @IsOptional() @IsBoolean() accepted?: boolean;
  @IsOptional() @IsObject() scores?: Record<string, number>;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class CommentEntryDto implements CommentEntryRequest {
  @IsString() @MaxLength(2000) body!: string;
  @IsBoolean() visibleToApplicant!: boolean;
}

class RankDto {
  @IsUUID() entryId!: string;
  @ValidateIf((o: RankDto) => o.rank !== null)
  @IsInt() @Min(1) rank!: number | null;
}
export class RankingDto implements RankingRequest {
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => RankDto) ranks!: RankDto[];
}

// ── AD-9 ──
export class ContestStatusDto implements ContestStatusRequest {
  @IsIn([...CONTEST_STATUS_ACTIONS]) status!: ContestStatusRequest['status'];
  @IsOptional() @IsString() @MaxLength(CONTEST_REJECTION_MAX) reason?: string;
  @IsOptional() @IsDateString() submittedAt?: string;
}

export class AddReviewerDto implements AddReviewerRequest {
  @IsUUID() accountId!: string;
}

export class AddEntryDto implements AddEntryRequest {
  @IsUUID() creatorId!: string;
  @IsOptional() @IsUUID() workId?: string;
  @IsOptional() @IsUUID() illustrationId?: string;
}

export class VotingDto implements ContestVotingRequest {
  @IsBoolean() publicVoting!: boolean;
  @IsInt() @Min(0) @Max(100) publicWeight!: number;
}
