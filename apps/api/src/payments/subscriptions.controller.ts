import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import type { CreateSubscriptionResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { SubscriptionsService } from './subscriptions.service';
import { CreateSubscriptionDto } from './dto/payments.dto';

/** MR-1: start a monthly subscription; MR-4 adds PATCH (tier change) and cancel. */
@Controller('subscriptions')
export class SubscriptionsController {
  constructor(private readonly subscriptions: SubscriptionsService) {}

  @Post()
  @UseGuards(SessionGuard)
  create(@Body() dto: CreateSubscriptionDto, @Req() req: AuthRequest): Promise<CreateSubscriptionResponse> {
    return this.subscriptions.create(req.accountId, dto, req.identityDegraded);
  }
}
