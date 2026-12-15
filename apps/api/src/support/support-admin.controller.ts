import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { AdminSupportTicketDetail, AdminSupportTicketsResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { SupportAdminService } from './support-admin.service';
import { ListSupportTicketsQueryDto, SupportTicketTextDto, UpdateSupportTicketDto } from './dto/support-admin.dto';

/** AD-14: staff only (maintainer + admin); the guard re-reads the role from the DB, so a member never reads a ticket. */
@Controller('admin/support/tickets')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin', 'maintainer')
export class SupportAdminController {
  constructor(private readonly service: SupportAdminService) {}

  @Get()
  list(@Query() q: ListSupportTicketsQueryDto): Promise<AdminSupportTicketsResponse> {
    return this.service.list(q.status, q.category, q.page);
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
