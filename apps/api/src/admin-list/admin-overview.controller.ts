import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import type { AdminOverview } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { AdminOverviewService } from './admin-overview.service';

@Controller('admin/overview')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin', 'maintainer')
export class AdminOverviewController {
  constructor(private readonly service: AdminOverviewService) {}

  @Get()
  overview(@Req() req: AuthRequest): Promise<AdminOverview> {
    return this.service.overview(req.accountId);
  }
}
