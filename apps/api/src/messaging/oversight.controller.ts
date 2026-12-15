import { Controller, Get, Param, ParseUUIDPipe, Query, Req, UseGuards } from '@nestjs/common';
import type { OversightConversationsResponse, OversightThreadResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { OversightService } from './oversight.service';
import { OversightListQueryDto, OversightThreadQueryDto, toListQuery, toThreadQuery } from './dto/oversight.dto';

/**
 * AD-11 « Surveillance des messages »: the role-gated exception to MC-9's participants-only read, on these routes
 * only. Admin + maintainer, the role re-read from the DB (RolesGuard). Read-only: there is no route to post, edit
 * or delete here (removing a message is AD-5 moderation).
 */
@Controller('admin/conversations')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin', 'maintainer')
export class OversightController {
  constructor(private readonly oversight: OversightService) {}

  @Get()
  list(@Req() req: AuthRequest, @Query() q: OversightListQueryDto): Promise<OversightConversationsResponse> {
    return this.oversight.list(req.accountId, toListQuery(q));
  }

  @Get(':id/messages')
  thread(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Query() q: OversightThreadQueryDto): Promise<OversightThreadResponse> {
    return this.oversight.thread(req.accountId, id, toThreadQuery(q));
  }
}
