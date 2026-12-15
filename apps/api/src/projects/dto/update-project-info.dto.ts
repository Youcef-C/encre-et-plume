import { IsArray, IsBoolean, IsObject, IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';
import type { ProjectVisibility, UpdateProjectInfoRequest } from '@encre-et-plume/shared';
import { PROJECT_SYNOPSIS_MAX } from '@encre-et-plume/shared';

// Shape validation only — semantic rules (non-empty title, hashtag normalization, cover
// ownership/kind/ready) live in ProjectsService.updateInfo (the trust boundary + tests).
// All fields optional: debounced field-level auto-save sends deltas.
export class UpdateProjectInfoDto implements UpdateProjectInfoRequest {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(PROJECT_SYNOPSIS_MAX) // Studio 5C « N / 600 caractères »
  synopsis?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  hashtags?: string[];

  @IsOptional()
  @IsBoolean()
  collabOpen?: boolean;

  // CS-14: En cours / Terminé — series and one-shots only (rule checked in the service).
  @IsOptional()
  @IsBoolean()
  complete?: boolean;

  // `null` clears the cover; `{ mediaId }` sets it. ValidateIf skips the object check for null;
  // the mediaId → ownership/kind/ready check happens in the service (F-10).
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsObject()
  cover?: { mediaId: string } | null;

  // ── Studio 5C — vocabularies (rhythm, warnings, genre, public, langue) and the visibility
  //    leadership gate are checked in ProjectsService.updateInfo ──
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(120)
  altTitle?: string | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  rhythm?: string | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  warnings?: string[];

  @IsOptional()
  @IsString()
  genre?: string;

  @IsOptional()
  @IsString()
  audienceRating?: string;

  @IsOptional()
  @IsString()
  language?: string;

  @IsOptional()
  @IsString()
  visibility?: ProjectVisibility;
}
