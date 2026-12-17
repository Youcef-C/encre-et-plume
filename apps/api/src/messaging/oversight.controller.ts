import { Controller, Get, Param, ParseUUIDPipe, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { OversightConversationsResponse, OversightThreadResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RedisService } from '../redis/redis.service';
import { ActionLogService } from '../action-log/action-log.service';
import { exportFilters, parseAdminListQuery } from '../admin-list/admin-list';
import { runAdminExport } from '../admin-list/csv-export';
import { OVERSIGHT_LIST_SPEC, OversightService } from './oversight.service';
import { OversightThreadQueryDto, toThreadQuery } from './dto/oversight.dto';

/**
 * AD-11 « Surveillance des messages »: the role-gated exception to MC-9's participants-only read, on these routes
 * only. Admin + maintainer, the role re-read from the DB (RolesGuard). Read-only: there is no route to post, edit
 * or delete here (removing a message is AD-5 moderation).
 */
@Controller('admin/conversations')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin', 'maintainer')
export class OversightController {
  constructor(
    private readonly oversight: OversightService,
    private readonly redis: RedisService,
    private readonly actionLog: ActionLogService,
  ) {}

  @Get()
  list(@Req() req: AuthRequest, @Query() raw: Record<string, unknown>): Promise<OversightConversationsResponse> {
    return this.oversight.list(req.accountId, parseAdminListQuery(raw, OVERSIGHT_LIST_SPEC));
  }

  // The conversations list only, through the same fail-closed audited scope as the list; no message content.
  @Get('export')
  async export(@Req() req: AuthRequest, @Res() res: Response, @Query() raw: Record<string, unknown>): Promise<void> {
    const q = parseAdminListQuery(raw, OVERSIGHT_LIST_SPEC);
    const { total, fetchChunk } = await this.oversight.exportList(req.accountId, q);
    await runAdminExport({ redis: this.redis, actionLog: this.actionLog }, req, res, {
      list: 'conversations',
      filename: 'conversations',
      filters: exportFilters(q),
      total,
      header: ['Type', 'Nom', 'Participants', 'Projet', 'Messages', 'Membres', 'Dernière activité'],
      fetchChunk,
    });
  }

  @Get(':id/messages')
  thread(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Query() q: OversightThreadQueryDto): Promise<OversightThreadResponse> {
    return this.oversight.thread(req.accountId, id, toThreadQuery(q));
  }
}
