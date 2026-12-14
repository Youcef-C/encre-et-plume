import { Body, Controller, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { IsIn, IsInt, IsOptional, IsString, ValidateIf } from 'class-validator';
import { NOVEL_STAGES, type NovelChapterState, type NovelStage, type UpdateManuscriptChapterRequest } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { NovelChaptersService } from './novel-chapters.service';

// Shape only — membership, « Écriture », the novel check, member holders, ranges and the « Validé »
// gate live in NovelChaptersService.
export class UpdateManuscriptChapterDto implements UpdateManuscriptChapterRequest {
  @IsOptional()
  @IsIn(NOVEL_STAGES)
  stage?: NovelStage;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  holderId?: string | null;

  @IsOptional()
  @IsInt()
  targetChars?: number;

  @IsOptional()
  @IsInt()
  position?: number;
}

/** Studio 6A/6B — a novel chapter's own writes (stage, la main, objectif de signes, place). */
@Controller('chapters')
@UseGuards(SessionGuard)
export class NovelChaptersController {
  constructor(private readonly novels: NovelChaptersService) {}

  @Patch(':id/manuscript')
  update(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateManuscriptChapterDto): Promise<NovelChapterState> {
    return this.novels.update(req.accountId, id, dto);
  }

  /** « Dupliquer » — the copy lands right after the source. */
  @Post(':id/duplicate')
  duplicate(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<{ id: string }> {
    return this.novels.duplicate(req.accountId, id);
  }
}
