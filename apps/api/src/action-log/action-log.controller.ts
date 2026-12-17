import { Controller, Get, Param, ParseUUIDPipe, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { ActionLogPage, ActionLogPeopleResponse, ActionLogStaffPage } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RedisService } from '../redis/redis.service';
import { exportFilters, parseAdminListQuery } from '../admin-list/admin-list';
import { runAdminExport } from '../admin-list/csv-export';
import { ACTION_LOG_STAFF_SPEC, ActionLogService } from './action-log.service';
import { ActionLogQueryDto, toQuery } from './action-log.dto';

/** AD-10: read-only (the log is append-only: no edit or delete route exists). Roles are read fresh from the DB. */
@Controller()
@UseGuards(SessionGuard, RolesGuard)
export class ActionLogController {
  constructor(
    private readonly log: ActionLogService,
    private readonly redis: RedisService,
  ) {}

  /** The caller's own log: the actor is the session, there is no id to tamper with. */
  @Get('me/action-log')
  async mine(@Req() req: AuthRequest, @Query() q: ActionLogQueryDto): Promise<ActionLogPage> {
    const page = await this.log.page(req.accountId, toQuery(q), true);
    // Task 25: the person's activity shows in « Voir en tant que », their IP addresses and browsers do not.
    return req.viewAs ? { ...page, items: page.items.map((i) => ({ ...i, ip: null, userAgent: null })) } : page;
  }

  @Get('admin/users/:id/action-log')
  @Roles('admin', 'maintainer')
  person(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Query() raw: Record<string, unknown>): Promise<ActionLogStaffPage> {
    return this.log.staffList(req.accountId, id, parseAdminListQuery(raw, ACTION_LOG_STAFF_SPEC));
  }

  @Get('admin/users/:id/action-log/export')
  @Roles('admin', 'maintainer')
  async export(@Req() req: AuthRequest, @Res() res: Response, @Param('id', ParseUUIDPipe) id: string, @Query() raw: Record<string, unknown>): Promise<void> {
    const q = parseAdminListQuery(raw, ACTION_LOG_STAFF_SPEC);
    const { total, fetchChunk } = await this.log.staffExport(req.accountId, id, q);
    await runAdminExport({ redis: this.redis, actionLog: this.log }, req, res, {
      list: 'action_log',
      filename: 'journal-activite',
      filters: { ...exportFilters(q), personId: id },
      total,
      header: ['Date', 'Action', 'Cible', 'Identifiant de la cible', 'Adresse IP', 'Navigateur'],
      fetchChunk,
    });
  }

  @Get('admin/action-log/people')
  @Roles('admin', 'maintainer')
  people(@Query('search') search?: string): Promise<ActionLogPeopleResponse> {
    return this.log.people(search);
  }
}
