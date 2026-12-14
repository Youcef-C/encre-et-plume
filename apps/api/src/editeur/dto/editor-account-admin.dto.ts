import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import {
  EDITOR_DECISIONS,
  EDITOR_DECISION_REASON_MAX,
  EDITOR_VERIFICATION_STATUSES,
  type EditorDecision,
  type EditorDecisionRequest,
  type EditorVerificationStatus,
} from '@encre-et-plume/shared';

export class ListEditorAccountsQueryDto {
  @IsOptional()
  @IsIn(EDITOR_VERIFICATION_STATUSES)
  status: EditorVerificationStatus = 'pending';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;
}

export class EditorDecisionDto implements EditorDecisionRequest {
  @IsIn(EDITOR_DECISIONS)
  decision!: EditorDecision;

  @IsOptional()
  @IsString()
  @MaxLength(EDITOR_DECISION_REASON_MAX)
  reason?: string;
}
