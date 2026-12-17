import { ArrayNotEmpty, IsArray, IsBoolean, IsInt, IsObject, IsOptional, IsString, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import type { CreateChapterRequest, PublishChapterRequest, UpdateChapterPageOrderRequest, UpdateChapterRequest } from '@encre-et-plume/shared';
import { CHAPTER_END_NOTE_MAX, CHAPTER_RESUME_MAX, TARGET_PAGES_MAX } from '@encre-et-plume/shared';

const TARGET_PAGES_MESSAGE = 'Le nombre de planches prévues doit être un entier de 1 à 999.';

// Shape validation only — membership, « Écriture », number uniqueness and page ownership live in
// ChaptersService (the server is the truth for the collision warning, never the client).

// R2-2: both optional so the Tableau "＋" chip can POST an empty body; the service assigns the next
// number transactionally and defaults the title. A *provided* blank title is still a 400 there.
export class CreateChapterDto implements CreateChapterRequest {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  number?: number;

  @IsOptional()
  @IsString()
  @MaxLength(CHAPTER_RESUME_MAX) // Studio 5E « N / 400 caractères »
  resume?: string;

  // Optional planned length: null or an integer 1 to 999.
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt({ message: TARGET_PAGES_MESSAGE })
  @Min(1, { message: TARGET_PAGES_MESSAGE })
  @Max(TARGET_PAGES_MAX, { message: TARGET_PAGES_MESSAGE })
  targetPages?: number | null;
}

// CS-6 — shape only. That the ids are exactly THIS chapter's current cards (a complete permutation)
// is the service's check: it needs the DB, and it is the rule that keeps the slots contiguous.
export class UpdateChapterPageOrderDto implements UpdateChapterPageOrderRequest {
  @IsArray()
  @ArrayNotEmpty()
  @IsString({ each: true })
  pageIds!: string[];
}

export class UpdateChapterDto implements UpdateChapterRequest {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  number?: number;

  @IsOptional()
  @IsString()
  @MaxLength(CHAPTER_RESUME_MAX) // Studio 5E « N / 400 caractères »
  resume?: string;

  // CS-6 — « Couverture » toggle.
  @IsOptional()
  @IsBoolean()
  hasCover?: boolean;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt({ message: TARGET_PAGES_MESSAGE })
  @Min(1, { message: TARGET_PAGES_MESSAGE })
  @Max(TARGET_PAGES_MAX, { message: TARGET_PAGES_MESSAGE })
  targetPages?: number | null;

  // ── Studio 5E — vocabulary, date and cover-media rules live in ChaptersService ──
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsObject()
  coverImage?: { mediaId: string } | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  warnings?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(CHAPTER_END_NOTE_MAX)
  endNote?: string | null;

  @IsOptional()
  @IsString()
  publishAt?: string;

  // ── Studio 5F « Enregistrer le brouillon » — leadership gate lives in ChaptersService ──
  @IsOptional()
  @IsBoolean()
  premium?: boolean;

  @IsOptional()
  @IsBoolean()
  allowComments?: boolean;

  @IsOptional()
  @IsBoolean()
  allowOffline?: boolean;

  @IsOptional()
  @IsBoolean()
  readingVersion?: boolean;
}

// Studio 5F — shape only; the checklist, the leadership gate and the date rule live in ChaptersService.
export class PublishChapterDto implements PublishChapterRequest {
  @IsOptional()
  @IsString()
  publishAt?: string;

  @IsBoolean()
  premium!: boolean;

  @IsBoolean()
  allowComments!: boolean;

  @IsBoolean()
  allowOffline!: boolean;

  @IsBoolean()
  readingVersion!: boolean;

  @IsBoolean()
  notifyFollowers!: boolean;
}
