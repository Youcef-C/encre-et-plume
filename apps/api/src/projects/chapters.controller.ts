import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { ChapterDto, ChapterListResponse, PublishChapterResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { ChaptersService } from './chapters.service';
import { CreateChapterDto, PublishChapterDto, UpdateChapterDto, UpdateChapterPageOrderDto } from './dto/chapter.dto';

/**
 * CS-7 project-scoped chapter routes (mirroring `POST /projects/:slug/pages`). Every route is
 * member-gated and every mutation « Écriture »-gated inside ChaptersService.
 */
@Controller('projects')
@UseGuards(SessionGuard)
export class ProjectChaptersController {
  constructor(private readonly chapters: ChaptersService) {}

  @Get(':slug/chapters')
  list(@Req() req: AuthRequest, @Param('slug') slug: string): Promise<ChapterListResponse> {
    return this.chapters.list(req.accountId, slug);
  }

  @Post(':slug/chapters')
  create(@Req() req: AuthRequest, @Param('slug') slug: string, @Body() dto: CreateChapterDto): Promise<ChapterDto> {
    return this.chapters.create(req.accountId, slug, dto);
  }
}

/** CS-7 chapter-scoped routes rooted at /chapters (mirroring PagesController at /pages). */
@Controller('chapters')
@UseGuards(SessionGuard)
export class ChaptersController {
  constructor(private readonly chapters: ChaptersService) {}

  @Patch(':id')
  update(@Req() req: AuthRequest, @Param('id') id: string, @Body() dto: UpdateChapterDto): Promise<ChapterDto> {
    return this.chapters.update(req.accountId, id, dto);
  }

  /** CS-6 — « Réorganiser les pages »: the chapter's complete page order. Returns the refreshed chapter. */
  @Patch(':id/page-order')
  pageOrder(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() dto: UpdateChapterPageOrderDto,
  ): Promise<ChapterDto> {
    return this.chapters.reorderPages(req.accountId, id, dto);
  }

  /** Studio 5F « Publier le chapitre » — leadership only; the checklist is re-checked server-side. */
  @Post(':id/publish')
  @HttpCode(200)
  publish(@Req() req: AuthRequest, @Param('id') id: string, @Body() dto: PublishChapterDto): Promise<PublishChapterResponse> {
    return this.chapters.publish(req.accountId, id, dto);
  }

  /** PUB-1 « Dépublier » — leadership only; back to draft (see ChaptersService.unpublish). */
  @Post(':id/unpublish')
  @HttpCode(204)
  unpublish(@Req() req: AuthRequest, @Param('id') id: string): Promise<void> {
    return this.chapters.unpublish(req.accountId, id);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Req() req: AuthRequest, @Param('id') id: string): Promise<void> {
    return this.chapters.remove(req.accountId, id);
  }
}
