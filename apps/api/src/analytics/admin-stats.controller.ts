import { BadRequestException, Controller, Get, Query, UseGuards } from '@nestjs/common';
import { trendPeriod, type AdminStats } from '@encre-et-plume/shared';
import { SessionGuard } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { AdminStatsService } from './admin-stats.service';

const KEYS = ['window', 'from', 'to'];

/** AD-7: platform stats, admin only (the guard re-reads the role from the DB). Task 36: the page's period, the same
 *  `window` / `from` / `to` as GET /editeur/trends (the « Genre » / « Format » filters do not apply here). */
@Controller('admin/stats')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin')
export class AdminStatsController {
  constructor(private readonly service: AdminStatsService) {}

  @Get()
  stats(@Query() raw: Record<string, unknown>): Promise<AdminStats> {
    for (const [k, v] of Object.entries(raw)) {
      if (!KEYS.includes(k)) throw new BadRequestException(`Paramètre inconnu : ${k}.`);
      if (typeof v !== 'string') throw new BadRequestException(`Paramètre invalide : ${k}.`);
    }
    const q = raw as Record<string, string>;
    const period = trendPeriod({ window: q['window'], from: q['from'], to: q['to'] });
    if (typeof period === 'string') throw new BadRequestException(period);
    return this.service.stats(period);
  }
}
