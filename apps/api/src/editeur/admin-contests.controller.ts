import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { AdminContestCounts, AdminContestDto, AdminListResponse, OrganizerContestDto } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RedisService } from '../redis/redis.service';
import { ActionLogService } from '../action-log/action-log.service';
import { exportFilters, parseAdminListQuery } from '../admin-list/admin-list';
import { runAdminExport } from '../admin-list/csv-export';
import { CONTESTS_LIST_SPEC, ContestJudgingService } from './contest-judging.service';
import { ContestBriefDto, ContestStatusDto } from './dto/contest-organizer.dto';

/** AD-9: staff (maintainer, admin; role read from the DB by RolesGuard) run platform contests and moderate every contest. Each decision is audited by the organizer service. */
@Controller('admin/contests')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin', 'maintainer')
export class AdminContestsController {
  constructor(
    private readonly service: ContestJudgingService,
    private readonly redis: RedisService,
    private readonly actionLog: ActionLogService,
  ) {}

  /** The `state` filter takes `pending` for the editors' contests waiting for approval (AD-9 « Approuver »). */
  @Get()
  list(@Query() raw: Record<string, unknown>): Promise<AdminListResponse<AdminContestDto>> {
    return this.service.adminList(parseAdminListQuery(raw, CONTESTS_LIST_SPEC));
  }

  @Get('counts')
  counts(): Promise<AdminContestCounts> {
    return this.service.adminCounts();
  }

  // Static path before ':id'.
  @Get('export')
  async export(@Req() req: AuthRequest, @Res() res: Response, @Query() raw: Record<string, unknown>): Promise<void> {
    const q = parseAdminListQuery(raw, CONTESTS_LIST_SPEC);
    await runAdminExport({ redis: this.redis, actionLog: this.actionLog }, req, res, {
      list: 'contests',
      filename: 'concours',
      filters: exportFilters(q),
      total: await this.service.adminCount(q),
      header: ['Titre', 'Organisation', 'État', 'Date limite', 'Participations', 'Créé le', 'Publié le'],
      fetchChunk: (skip, take) => this.service.adminExportRows(q, skip, take),
    });
  }

  @Post()
  create(@Req() req: AuthRequest, @Body() dto: ContestBriefDto): Promise<OrganizerContestDto> {
    return this.service.adminCreate(req.accountId, dto);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<AdminContestDto> {
    return this.service.adminGet(id);
  }

  @Put(':id')
  update(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ContestBriefDto): Promise<OrganizerContestDto> {
    return this.service.adminUpdate(req.accountId, id, dto);
  }

  @Patch(':id')
  status(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ContestStatusDto): Promise<AdminContestDto> {
    return this.service.setStatus(req.accountId, id, dto.status, dto.reason, dto.submittedAt);
  }
}
