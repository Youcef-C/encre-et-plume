import { Body, Controller, Get, HttpCode, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { NotificationPreferencesResponse, UnsubscribeResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { NotificationPreferencesService } from './preferences.service';
import { UpdateNotificationPreferencesDto } from './dto/update-notification-preferences.dto';
import { UnsubscribeDto } from './dto/unsubscribe.dto';
import { ActionLogService } from '../action-log/action-log.service';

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

/** POST /unsubscribe — public, no authentication required. */
@Controller('unsubscribe')
export class UnsubscribeController {
  constructor(private readonly service: NotificationPreferencesService) {}

  @Post()
  @HttpCode(200)
  unsubscribe(@Body() dto: UnsubscribeDto): Promise<UnsubscribeResponse> {
    return this.service.unsubscribe(dto.token);
  }

  /**
   * F-16, RFC 8058 one-click: the URL in every opt-out e-mail's `List-Unsubscribe` header. The mail client POSTs
   * `List-Unsubscribe=One-Click` (a form body, ignored) and the token rides in the query string. Never on GET
   * (link scanners prefetch those).
   */
  @Post('one-click')
  @HttpCode(200)
  oneClick(@Query('token') token: string | undefined): Promise<UnsubscribeResponse> {
    return this.service.unsubscribe(token ?? '');
  }
}
