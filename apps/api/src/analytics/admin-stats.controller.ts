import { Controller, Get, UseGuards } from '@nestjs/common';
import type { AdminStats } from '@encre-et-plume/shared';
import { SessionGuard } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { AdminStatsService } from './admin-stats.service';

/** AD-7: platform stats, admin only (the guard re-reads the role from the DB). */
@Controller('admin/stats')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin')
export class AdminStatsController {
  constructor(private readonly service: AdminStatsService) {}

  @Get()
  stats(): Promise<AdminStats> {
    return this.service.stats();
  }
}
