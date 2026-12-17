import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import type { AdminStats } from '@encre-et-plume/shared';
import { SessionGuard } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { AdminStatsService } from './admin-stats.service';
import { asAdmin, parseTrendsQuery } from '../editeur/trends-query';

/** AD-7: platform stats, admin only (the guard re-reads the role from the DB). Task 36: the page's query, the same as
 *  GET /editeur/trends (period, « Genre » / « Format » filters; 400 in French otherwise). The filters narrow the
 *  « lectures » figures, the most read genres and works. Always the `admin` scope (Task 36 fix 2): RolesGuard re-read the
 *  live role, only an admin gets here, and the scope is never read from the query. */
@Controller('admin/stats')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin')
export class AdminStatsController {
  constructor(private readonly service: AdminStatsService) {}

  @Get()
  stats(@Query() raw: Record<string, unknown>): Promise<AdminStats> {
    return this.service.stats(asAdmin(parseTrendsQuery(raw)));
  }
}
