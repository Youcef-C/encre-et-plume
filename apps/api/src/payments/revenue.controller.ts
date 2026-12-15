import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import {
  REVENUE_TREND_MONTHS,
  type RevenueActivityResponse,
  type RevenueByTier,
  type RevenueOverview,
  type RevenueProjectsResponse,
  type RevenueTrend,
} from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RevenueService } from './revenue.service';
import { RevenueActivityQueryDto, RevenuePageQueryDto, RevenueTrendQueryDto } from './dto/payments.dto';

/** MR-5 « Revenus »: read-only, the caller's own figures (its memberships decide what it sees, service-side). */
@Controller('revenue')
export class RevenueController {
  constructor(private readonly revenue: RevenueService) {}

  @Get('overview')
  @UseGuards(SessionGuard)
  overview(@Req() req: AuthRequest): Promise<RevenueOverview> {
    return this.revenue.overview(req.accountId);
  }

  @Get('projects')
  @UseGuards(SessionGuard)
  projects(@Query() q: RevenuePageQueryDto, @Req() req: AuthRequest): Promise<RevenueProjectsResponse> {
    return this.revenue.projects(req.accountId, { cursor: q.cursor });
  }

  @Get('trend')
  @UseGuards(SessionGuard)
  trend(@Query() q: RevenueTrendQueryDto, @Req() req: AuthRequest): Promise<RevenueTrend> {
    return this.revenue.trend(req.accountId, q.months ? Number(q.months) : REVENUE_TREND_MONTHS);
  }

  @Get('by-tier')
  @UseGuards(SessionGuard)
  byTier(@Req() req: AuthRequest): Promise<RevenueByTier> {
    return this.revenue.byTier(req.accountId);
  }

  @Get('activity')
  @UseGuards(SessionGuard)
  activity(@Query() q: RevenueActivityQueryDto, @Req() req: AuthRequest): Promise<RevenueActivityResponse> {
    return this.revenue.activity(req.accountId, { cursor: q.cursor });
  }
}
