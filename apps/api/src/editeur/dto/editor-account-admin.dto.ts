import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, IsUrl, IsUUID, Matches, MaxLength } from 'class-validator';
import {
  ADMIN_BULK_MAX,
  EDITOR_DECISIONS,
  EDITOR_DECISION_REASON_MAX,
  type AddEditorAccountRequest,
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

/** Task 26: POST /admin/editor-accounts. Same limits as the person's own request (house 120, site 300); the note is the decision note. */
export class AddEditorAccountDto implements AddEditorAccountRequest {
  @IsUUID()
  accountId!: string;

  @IsString()
  @Matches(/\S/, { message: 'Nom de la maison requis' })
  @MaxLength(120)
  houseName!: string;

  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(300)
  website?: string;

  @IsOptional()
  @IsString()
  @MaxLength(EDITOR_DECISION_REASON_MAX)
  note?: string;
}
