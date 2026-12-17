import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { AdminBulkResult, AdminListResponse, AdminSupportTicketDetail, AdminSupportTicketItem } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RedisService } from '../redis/redis.service';
import { ActionLogService } from '../action-log/action-log.service';
import { exportFilters, parseAdminListQuery } from '../admin-list/admin-list';
import { runAdminExport } from '../admin-list/csv-export';
import { SUPPORT_LIST_SPEC, SupportAdminService } from './support-admin.service';
import { BulkSupportTicketsDto, SupportTicketTextDto, UpdateSupportTicketDto } from './dto/support-admin.dto';

/** AD-14: staff only (maintainer + admin); the guard re-reads the role from the DB, so a member never reads a ticket. */
@Controller('admin/support/tickets')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin', 'maintainer')
export class SupportAdminController {
  constructor(
    private readonly service: SupportAdminService,
    private readonly redis: RedisService,
    private readonly actionLog: ActionLogService,
  ) {}

  @Get()
  list(@Query() raw: Record<string, unknown>): Promise<AdminListResponse<AdminSupportTicketItem>> {
    return this.service.list(parseAdminListQuery(raw, SUPPORT_LIST_SPEC));
  }

  // Static paths before ':id'.
  @Get('export')
  async export(@Req() req: AuthRequest, @Res() res: Response, @Query() raw: Record<string, unknown>): Promise<void> {
    const q = parseAdminListQuery(raw, SUPPORT_LIST_SPEC);
    await runAdminExport({ redis: this.redis, actionLog: this.actionLog }, req, res, {
      list: 'support_tickets',
      filename: 'assistance',
      filters: exportFilters(q),
      total: await this.service.count(q),
      header: ['Date', 'Sujet', 'Catégorie', 'Statut', 'Expéditeur', 'Responsable'],
      fetchChunk: (skip, take) => this.service.exportRows(q, skip, take),
    });
  }

  @Post('bulk')
  bulk(@Req() req: AuthRequest, @Body() dto: BulkSupportTicketsDto): Promise<AdminBulkResult> {
    return this.service.bulk(req.accountId, dto.action, dto.ids);
  }

  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string): Promise<AdminSupportTicketDetail> {
    return this.service.detail(id);
  }

  @Patch(':id')
  update(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateSupportTicketDto): Promise<AdminSupportTicketDetail> {
    return this.service.update(req.accountId, id, dto);
  }

  @Post(':id/reply')
  reply(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SupportTicketTextDto): Promise<AdminSupportTicketDetail> {
    return this.service.reply(req.accountId, id, dto.body.trim());
  }

  @Post(':id/replies/:eventId/resend')
  resend(@Param('id', ParseUUIDPipe) id: string, @Param('eventId', ParseUUIDPipe) eventId: string): Promise<AdminSupportTicketDetail> {
    return this.service.resend(id, eventId);
  }

  @Post(':id/notes')
  note(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SupportTicketTextDto): Promise<AdminSupportTicketDetail> {
    return this.service.note(req.accountId, id, dto.body.trim());
  }
}
