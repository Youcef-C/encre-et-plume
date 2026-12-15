import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Query, Req, UseGuards } from '@nestjs/common';
import type { AdminReportCounts, AdminReportDetail, AdminReportsResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { ReportsAdminService } from './reports-admin.service';
import { ListReportsQueryDto, ReportActionDto } from './dto/report-admin.dto';

/** AD-2: moderation staff only (maintainer + admin); the guard re-reads the role from the DB. */
@Controller('admin/reports')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin', 'maintainer')
export class ReportsAdminController {
  constructor(private readonly service: ReportsAdminService) {}

  @Get()
  list(@Query() q: ListReportsQueryDto): Promise<AdminReportsResponse> {
    return this.service.list(q.status, q.page);
  }

  // Static path before ':id'.
  @Get('counts')
  counts(): Promise<AdminReportCounts> {
    return this.service.counts();
  }

  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string): Promise<AdminReportDetail> {
    return this.service.detail(id);
  }

  @Patch(':id')
  act(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReportActionDto): Promise<AdminReportDetail> {
    return this.service.act(id, req.accountId, dto);
  }
}
