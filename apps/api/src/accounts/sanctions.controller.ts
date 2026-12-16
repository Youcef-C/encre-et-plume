import { Body, Controller, Get, HttpCode, HttpException, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { AdminAppealItem, AdminListResponse, AdminSanctionsResponse, AppealByTokenResponse, AppealDto, MySanctionsResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RedisService } from '../redis/redis.service';
import { ActionLogService } from '../action-log/action-log.service';
import { exportFilters, parseAdminListQuery } from '../admin-list/admin-list';
import { runAdminExport } from '../admin-list/csv-export';
import { APPEALS_LIST_SPEC, SanctionsService } from './sanctions.service';
import { AppealLookupDto, DecideAppealDto, FileAppealByTokenDto, FileAppealDto, IssueSanctionDto, LiftSanctionDto } from './dto/sanction.dto';

/** AD-13 staff side: admin or maintainer (a ban, its lift and its appeal stay admin only, enforced in the service from the DB role). */
@Controller('admin')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin', 'maintainer')
export class SanctionsAdminController {
  constructor(
    private readonly sanctions: SanctionsService,
    private readonly redis: RedisService,
    private readonly actionLog: ActionLogService,
  ) {}

  @Post('users/:id/sanctions')
  @HttpCode(204)
  issue(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: IssueSanctionDto): Promise<void> {
    return this.sanctions.issue(req.accountId, id, dto);
  }

  @Get('users/:id/sanctions')
  history(@Param('id', ParseUUIDPipe) id: string, @Query('cursor', new ParseUUIDPipe({ optional: true })) cursor?: string): Promise<AdminSanctionsResponse> {
    return this.sanctions.history(id, cursor);
  }

  @Post('sanctions/:id/lift')
  @HttpCode(204)
  lift(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: LiftSanctionDto): Promise<void> {
    return this.sanctions.lift(req.accountId, id, dto.reason);
  }

  @Get('appeals')
  appeals(@Req() req: AuthRequest, @Query() raw: Record<string, unknown>): Promise<AdminListResponse<AdminAppealItem>> {
    return this.sanctions.listAppeals(req.accountId, parseAdminListQuery(raw, APPEALS_LIST_SPEC));
  }

  // Under the same visibility rules as the list: a maintainer's export never holds a ban appeal.
  @Get('appeals/export')
  async exportAppeals(@Req() req: AuthRequest, @Res() res: Response, @Query() raw: Record<string, unknown>): Promise<void> {
    const q = parseAdminListQuery(raw, APPEALS_LIST_SPEC);
    await runAdminExport({ redis: this.redis, actionLog: this.actionLog }, req, res, {
      list: 'appeals',
      filename: 'appels',
      filters: exportFilters(q),
      total: await this.sanctions.countAppeals(req.accountId, q),
      header: ['Déposé le', 'Personne', 'Sanction', 'Motif de la sanction', 'Statut', 'Décidé par', 'Décidé le', 'Réponse'],
      fetchChunk: (skip, take) => this.sanctions.exportAppeals(req.accountId, q, skip, take),
    });
  }

  @Patch('appeals/:id')
  @HttpCode(204)
  decide(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DecideAppealDto): Promise<void> {
    return this.sanctions.decide(req.accountId, id, dto);
  }
}

/** AD-13 self side: strictly the caller's own (the account id is the session's, never a parameter). Open to a suspended account (SessionGuard allowlist). */
@Controller('me/sanctions')
@UseGuards(SessionGuard)
export class MySanctionsController {
  constructor(private readonly sanctions: SanctionsService) {}

  @Get()
  mine(@Req() req: AuthRequest, @Query('cursor', new ParseUUIDPipe({ optional: true })) cursor?: string): Promise<MySanctionsResponse> {
    return this.sanctions.mine(req.accountId, cursor);
  }

  @Post(':id/acknowledge')
  @HttpCode(204)
  acknowledge(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.sanctions.acknowledge(req.accountId, id);
  }

  @Post(':id/appeal')
  appeal(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: FileAppealDto): Promise<AppealDto> {
    return this.sanctions.fileAppeal(id, dto.message, req.accountId);
  }
}

const RL_LIMIT = 20;
const RL_WINDOW_SECS = 900;

/** AD-13: the appeal of a banned person, who has no session: the signed link is the credential. Rate limited per IP, fail closed. */
@Controller('appeals')
export class AppealsLinkController {
  constructor(
    private readonly sanctions: SanctionsService,
    private readonly redis: RedisService,
  ) {}

  // POST, not GET: the token is a credential and must stay out of URLs (proxy and access logs).
  @Post('lookup')
  @HttpCode(200)
  async sanction(@Req() req: AuthRequest, @Body() dto: AppealLookupDto): Promise<AppealByTokenResponse> {
    await this.rateLimit(req.ip);
    return this.sanctions.byToken(dto.token);
  }

  @Post()
  async file(@Req() req: AuthRequest, @Body() dto: FileAppealByTokenDto): Promise<AppealDto> {
    await this.rateLimit(req.ip);
    return this.sanctions.fileAppealByToken(dto.token, dto.message);
  }

  private async rateLimit(ip: string | undefined): Promise<void> {
    if (process.env['DISABLE_RATE_LIMIT'] === 'true' && process.env['NODE_ENV'] !== 'production') return;
    const key = `rl:appeal:${ip ?? 'unknown'}`;
    let count: number;
    try {
      count = await this.redis.incrOrThrow(key);
    } catch {
      throw new HttpException({ statusCode: 429, message: 'Service temporairement indisponible. Réessayez plus tard.', error: 'RATE_LIMIT_UNAVAILABLE' }, 429);
    }
    if (count === 1) await this.redis.expire(key, RL_WINDOW_SECS);
    if (count > RL_LIMIT) throw new HttpException({ statusCode: 429, message: 'Trop de tentatives. Réessayez plus tard.', error: 'RATE_LIMITED' }, 429);
  }
}
