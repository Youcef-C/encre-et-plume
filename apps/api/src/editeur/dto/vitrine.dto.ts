import { ArrayMaxSize, IsArray, IsUUID } from 'class-validator';
import { EDITOR_VITRINE_SLOTS, type SetEditorVitrineRequest } from '@encre-et-plume/shared';

/** PE-1 « Modifier la vitrine »: the complete new set, in slot order. */
export class SetVitrineDto implements SetEditorVitrineRequest {
  @IsArray() @ArrayMaxSize(EDITOR_VITRINE_SLOTS) @IsUUID('all', { each: true }) workIds!: string[];
}

/** Task 24: POST /editeur/reperees body. */
export class ScoutAddDto {
  @IsUUID() workId!: string;
}
