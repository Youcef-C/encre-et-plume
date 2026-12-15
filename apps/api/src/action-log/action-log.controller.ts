import { Controller, Get, Param, ParseUUIDPipe, Query, Req, UseGuards } from '@nestjs/common';
import type { ActionLogPage, ActionLogPeopleResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { ActionLogService } from './action-log.service';
import { ActionLogQueryDto, toQuery } from './action-log.dto';

/** AD-10: read-only (the log is append-only: no edit or delete route exists). Roles are read fresh from the DB. */
@Controller()
@UseGuards(SessionGuard, RolesGuard)
export class ActionLogController {
  constructor(private readonly log: ActionLogService) {}

  /** The caller's own log: the actor is the session, there is no id to tamper with. */
  @Get('me/action-log')
  mine(@Req() req: AuthRequest, @Query() q: ActionLogQueryDto): Promise<ActionLogPage> {
    return this.log.page(req.accountId, toQuery(q), true);
  }

  @Get('admin/users/:id/action-log')
  @Roles('admin', 'maintainer')
  person(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Query() q: ActionLogQueryDto): Promise<ActionLogPage> {
    return this.log.forStaff(req.accountId, id, toQuery(q));
  }

  @Get('admin/action-log/people')
  @Roles('admin', 'maintainer')
  people(@Query('search') search?: string): Promise<ActionLogPeopleResponse> {
    return this.log.people(search);
  }
}
