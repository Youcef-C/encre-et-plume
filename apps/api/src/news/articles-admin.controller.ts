import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { AdminArticle, AdminArticleItem, AdminListResponse, ArticlePreview } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RedisService } from '../redis/redis.service';
import { ActionLogService } from '../action-log/action-log.service';
import { exportFilters, parseAdminListQuery } from '../admin-list/admin-list';
import { runAdminExport } from '../admin-list/csv-export';
import { ARTICLES_LIST_SPEC, ArticlesAdminService } from './articles-admin.service';
import { CreateArticleDto, PreviewArticleDto, PublishArticleDto, RejectArticleDto, UpdateArticleDto } from './dto/article.dto';

/**
 * AD-8: article authoring. The guard lets staff and VERIFIED editors in (RolesGuard reads role + verified from the DB);
 * what each may do to which article is decided per call by the service.
 */
@Controller('admin/articles')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin', 'maintainer', 'editor')
export class ArticlesAdminController {
  constructor(
    private readonly service: ArticlesAdminService,
    private readonly redis: RedisService,
    private readonly actionLog: ActionLogService,
  ) {}

  @Get()
  async list(@Req() req: AuthRequest, @Query() raw: Record<string, unknown>): Promise<AdminListResponse<AdminArticleItem>> {
    return this.service.list(await this.service.actor(req.accountId), parseAdminListQuery(raw, ARTICLES_LIST_SPEC));
  }

  // Static path before ':id'. Staff only: a publisher has no export, enforced here and not by the screen.
  @Get('export')
  async export(@Req() req: AuthRequest, @Res() res: Response, @Query() raw: Record<string, unknown>): Promise<void> {
    const actor = await this.service.actor(req.accountId);
    if (actor.role === 'editor') throw new ForbiddenException();
    const q = parseAdminListQuery(raw, ARTICLES_LIST_SPEC);
    await runAdminExport({ redis: this.redis, actionLog: this.actionLog }, req, res, {
      list: 'articles',
      filename: 'articles',
      filters: exportFilters(q),
      total: await this.service.count(actor, q),
      header: ['Titre', 'Statut', 'Catégorie', 'Auteur', 'Concours', 'Créé le', 'Publié le', 'Programmé le'],
      fetchChunk: (skip, take) => this.service.exportRows(actor, q, skip, take),
    });
  }

  @Post('preview')
  @HttpCode(200)
  preview(@Body() dto: PreviewArticleDto): ArticlePreview {
    return this.service.preview(dto.body);
  }

  @Post()
  async create(@Req() req: AuthRequest, @Body() dto: CreateArticleDto): Promise<AdminArticle> {
    return this.service.create(await this.service.actor(req.accountId), dto);
  }

  @Get(':id')
  async get(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<AdminArticle> {
    return this.service.get(await this.service.actor(req.accountId), id);
  }

  @Patch(':id')
  async update(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateArticleDto): Promise<AdminArticle> {
    return this.service.update(await this.service.actor(req.accountId), id, dto);
  }

  @Post(':id/publish')
  @HttpCode(200)
  async publish(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PublishArticleDto): Promise<AdminArticle> {
    return this.service.publish(await this.service.actor(req.accountId), id, dto.scheduledAt);
  }

  @Post(':id/unpublish')
  @HttpCode(200)
  async unpublish(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<AdminArticle> {
    return this.service.unpublish(await this.service.actor(req.accountId), id);
  }

  @Post(':id/reject')
  @HttpCode(200)
  async reject(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectArticleDto): Promise<AdminArticle> {
    return this.service.reject(await this.service.actor(req.accountId), id, dto.reason);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.service.remove(await this.service.actor(req.accountId), id);
  }
}
