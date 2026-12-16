import { Body, Controller, Get, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { AdminBulkResult, AdminContentResponse, ContentStatusResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RedisService } from '../redis/redis.service';
import { ActionLogService } from '../action-log/action-log.service';
import { exportFilters, parseAdminListQuery } from '../admin-list/admin-list';
import { runAdminExport } from '../admin-list/csv-export';
import { CONTENT_LIST_SPEC, ContentModerationService } from './content-moderation.service';
import { BulkContentDto, ContentParamsDto, ContentStatusDto } from './dto/content-moderation.dto';

/** AD-4: editorial staff only (maintainer + admin); the guard re-reads the role from the DB. */
@Controller('admin/content')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin', 'maintainer')
export class ContentModerationController {
  constructor(
    private readonly service: ContentModerationService,
    private readonly redis: RedisService,
    private readonly actionLog: ActionLogService,
  ) {}

  @Get()
  list(@Query() raw: Record<string, unknown>): Promise<AdminContentResponse> {
    return this.service.list(parseAdminListQuery(raw, CONTENT_LIST_SPEC));
  }

  // Static paths before ':type/:id/status'.
  @Get('export')
  async export(@Req() req: AuthRequest, @Res() res: Response, @Query() raw: Record<string, unknown>): Promise<void> {
    const q = parseAdminListQuery(raw, CONTENT_LIST_SPEC);
    await runAdminExport({ redis: this.redis, actionLog: this.actionLog }, req, res, {
      list: 'content',
      filename: 'contenus',
      filters: exportFilters(q),
      total: await this.service.count(q),
      header: ['Publication', 'Titre', 'Crédits', 'Statut'],
      fetchChunk: (skip, take) => this.service.exportRows(q, skip, take),
    });
  }

  @Post('bulk')
  bulk(@Req() req: AuthRequest, @Body() dto: BulkContentDto): Promise<AdminBulkResult> {
    return this.service.bulk(req.accountId, dto.status, dto.reason, dto.ids);
  }

  @Patch(':type/:id/status')
  setStatus(@Req() req: AuthRequest, @Param() p: ContentParamsDto, @Body() dto: ContentStatusDto): Promise<ContentStatusResponse> {
    return this.service.setStatus(req.accountId, p.type, p.id, dto);
  }
}
