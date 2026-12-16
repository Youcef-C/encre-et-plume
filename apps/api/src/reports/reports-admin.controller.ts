import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { AdminBulkResult, AdminListResponse, AdminReportCounts, AdminReportDetail, AdminReportItem } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RedisService } from '../redis/redis.service';
import { ActionLogService } from '../action-log/action-log.service';
import { exportFilters, parseAdminListQuery } from '../admin-list/admin-list';
import { runAdminExport } from '../admin-list/csv-export';
import { REPORTS_LIST_SPEC, ReportsAdminService } from './reports-admin.service';
import { BulkReportsDto, ReportActionDto } from './dto/report-admin.dto';

/** AD-2: moderation staff only (maintainer + admin); the guard re-reads the role from the DB. */
@Controller('admin/reports')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin', 'maintainer')
export class ReportsAdminController {
  constructor(
    private readonly service: ReportsAdminService,
    private readonly redis: RedisService,
    private readonly actionLog: ActionLogService,
  ) {}

  @Get()
  list(@Query() raw: Record<string, unknown>): Promise<AdminListResponse<AdminReportItem>> {
    return this.service.list(parseAdminListQuery(raw, REPORTS_LIST_SPEC));
  }

  @Get('export')
  async export(@Req() req: AuthRequest, @Res() res: Response, @Query() raw: Record<string, unknown>): Promise<void> {
    const q = parseAdminListQuery(raw, REPORTS_LIST_SPEC);
    await runAdminExport({ redis: this.redis, actionLog: this.actionLog }, req, res, {
      list: 'reports',
      filename: 'signalements',
      filters: exportFilters(q),
      total: await this.service.count(q),
      header: ['Date', 'Contenu', 'Motif', 'Statut'],
      fetchChunk: (skip, take) => this.service.exportRows(q, skip, take),
    });
  }

  @Post('bulk')
  bulk(@Req() req: AuthRequest, @Body() dto: BulkReportsDto): Promise<AdminBulkResult> {
    return this.service.bulk(req.accountId, dto.action, dto.note, dto.ids);
  }

  // Static path before ':id'.
  @Get('counts')
  counts(): Promise<AdminReportCounts> {
    return this.service.counts();
  }

  @Get('person/:id')
  person(@Param('id', ParseUUIDPipe) id: string): Promise<{ displayName: string }> {
    return this.service.person(id);
  }

  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string): Promise<AdminReportDetail> {
    return this.service.detail(id);
  }

  @Patch(':id')
  act(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReportActionDto): Promise<AdminReportDetail> {
    return this.service.act(id, req.accountId, dto);
  }
}
