import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import type { SubscriberMetrics, SubscribersResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { SubscribersService } from './subscribers.service';
import { SubscribersQueryDto, SupportTiersQueryDto } from './dto/payments.dto';

/** MR-4 « Abonnements du projet »: the scope owner's roster and metrics (ownership checked in the service). */
@Controller('subscribers')
export class SubscribersController {
  constructor(private readonly subscribers: SubscribersService) {}

  @Get()
  @UseGuards(SessionGuard)
  roster(@Query() q: SubscribersQueryDto, @Req() req: AuthRequest): Promise<SubscribersResponse> {
    return this.subscribers.roster(req.accountId, { scope: q.scope, id: q.id, filter: q.filter, cursor: q.cursor });
  }

  @Get('metrics')
  @UseGuards(SessionGuard)
  metrics(@Query() q: SupportTiersQueryDto, @Req() req: AuthRequest): Promise<SubscriberMetrics> {
    return this.subscribers.metrics(req.accountId, q.scope, q.id);
  }
}
