import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import {
  ADMIN_BULK_MAX,
  EDITOR_DECISIONS,
  EDITOR_DECISION_REASON_MAX,
  type EditorDecision,
  type EditorDecisionRequest,
} from '@encre-et-plume/shared';

export class EditorDecisionDto implements EditorDecisionRequest {
  @IsIn(EDITOR_DECISIONS)
  decision!: EditorDecision;

  @IsOptional()
  @IsString()
  @MaxLength(EDITOR_DECISION_REASON_MAX)
  reason?: string;
}

export class BulkEditorDecisionDto extends EditorDecisionDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ADMIN_BULK_MAX)
  @IsUUID('all', { each: true })
  ids!: string[];
}
