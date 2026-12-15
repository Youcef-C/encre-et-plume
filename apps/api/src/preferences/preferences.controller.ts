import { Body, Controller, Get, HttpCode, HttpException, NotFoundException, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import type { NotificationPreferencesResponse, UnsubscribeResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { NotificationPreferencesService } from './preferences.service';
import { UpdateNotificationPreferencesDto } from './dto/update-notification-preferences.dto';
import { UnsubscribeDto } from './dto/unsubscribe.dto';
import { ActionLogService } from '../action-log/action-log.service';
import { RedisService } from '../redis/redis.service';

/** GET /me/notification-preferences, PATCH /me/notification-preferences — authenticated. */
@Controller('me/notification-preferences')
@UseGuards(SessionGuard)
export class NotificationPreferencesController {
  constructor(
    private readonly service: NotificationPreferencesService,
    private readonly actionLog: ActionLogService, // AD-10
  ) {}

  @Get()
  getPreferences(@Req() req: AuthRequest): Promise<NotificationPreferencesResponse> {
    return this.service.getMatrix(req.accountId);
  }

  @Patch()
  async updatePreferences(
    @Req() req: AuthRequest,
    @Body() dto: UpdateNotificationPreferencesDto,
  ): Promise<NotificationPreferencesResponse> {
    const matrix = await this.service.applyChanges(req.accountId, dto.changes);
    await this.actionLog.record({ actorId: req.accountId, action: 'preferences_update' });
    return matrix;
  }
}

/** F-16: there is no global throttler; each public route limits itself. Per client IP, a minute window. */
const RL_LIMIT = 120;
const RL_WINDOW_SECS = 60;

/** POST /unsubscribe — public, no authentication required. */
@Controller('unsubscribe')
export class UnsubscribeController {
  constructor(
    private readonly service: NotificationPreferencesService,
    private readonly redis: RedisService,
  ) {}

  @Post()
  @HttpCode(200)
  async unsubscribe(@Body() dto: UnsubscribeDto, @Req() req: Request): Promise<UnsubscribeResponse> {
    await this.rateLimit(req);
    return this.service.unsubscribe(dto.token);
  }

  /**
   * F-16, RFC 8058 one-click: the URL in every opt-out e-mail's `List-Unsubscribe` header. The mail client POSTs
   * `List-Unsubscribe=One-Click` (a form body, ignored) and the token rides in the query string. Never on GET
   * (link scanners prefetch those).
   */
  @Post('one-click')
  @HttpCode(200)
  async oneClick(@Query('token') token: string | undefined, @Req() req: Request): Promise<UnsubscribeResponse> {
    await this.rateLimit(req);
    return this.service.unsubscribe(token ?? '');
  }

  /** GET /unsubscribe/dev-token — hermetic e2e seam like the F-11/F-12 ones: positive opt-in only, never live by default. */
  @Get('dev-token')
  async devToken(@Query('email') email: string, @Query('type') type: string): Promise<{ token: string }> {
    if (process.env['ENABLE_DEV_AUTH_SEAMS'] !== 'true') throw new NotFoundException();
    const token = await this.service.devUnsubscribeToken(email ?? '', type ?? '');
    if (!token) throw new NotFoundException();
    return { token };
  }

  /**
   * Fail OPEN (incr answers 0 when Redis is down): unlike a login, an opt-out must never be lost to the limiter. The
   * generous limit leaves room for a mail provider's servers posting many people's one-click from one address.
   */
  private async rateLimit(req: Request): Promise<void> {
    if (process.env['DISABLE_RATE_LIMIT'] === 'true' && process.env['NODE_ENV'] !== 'production') return;
    const key = `rl:unsubscribe:${req.ip ?? 'unknown'}`;
    const count = await this.redis.incr(key);
    if (count === 1) await this.redis.expire(key, RL_WINDOW_SECS);
    if (count > RL_LIMIT) {
      throw new HttpException({ statusCode: 429, message: 'Trop de demandes. Réessayez dans une minute.', error: 'RATE_LIMITED' }, 429);
    }
  }
}
