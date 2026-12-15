import { IsIn, IsInt, IsObject, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import type {
  CorrectionStatus,
  CorrectionType,
  CreateCorrectionReplyRequest,
  DessinAnchor,
  ScenarioAnchor,
  UpdateCorrectionRequest,
} from '@encre-et-plume/shared';
import { CORRECTION_REPLY_MAX, CORRECTION_STATUSES } from '@encre-et-plume/shared';

// Shape validation only — the cross-field anchor bounds (from<to, region ⊆ 0–1), asset/document
// binding, membership and version stamping all live in CorrectionsService (single source of truth).

export class CreateCorrectionDto {
  @IsIn(['scenario', 'dessin'])
  type!: CorrectionType;

  @IsObject()
  anchor!: ScenarioAnchor | DessinAnchor;

  @IsOptional()
  @IsString()
  assetId?: string; // required for dessin (validated in the service)

  @IsString()
  @MaxLength(2000)
  description!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  caseNo?: number; // scenario only — the case the tagged comment attaches to (default 1)

  @IsOptional()
  @IsString()
  @MaxLength(40)
  caseRef?: string;

  @IsOptional()
  @IsString()
  assigneeId?: string;
}

export class UpdateCorrectionDto implements UpdateCorrectionRequest {
  @IsOptional()
  @IsIn(CORRECTION_STATUSES as unknown as string[])
  status?: CorrectionStatus;

  // Feedback round 2 (2026-09-01) — (re)assign after creation. `null` unassigns (IsOptional lets
  // null through); membership is validated in the service. At least one field must be present.
  @IsOptional()
  @IsString()
  assigneeId?: string | null;
}

/** Studio 1D « Répondre » — shape only; the service trims and refuses an empty reply. */
export class CreateCorrectionReplyDto implements CreateCorrectionReplyRequest {
  @IsString()
  @MaxLength(CORRECTION_REPLY_MAX)
  text!: string;
}
