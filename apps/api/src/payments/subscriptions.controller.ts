import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type {
  ChangeSubscriptionTierResponse,
  CreateSubscriptionResponse,
  MySubscriptionItem,
  MySubscriptionsResponse,
  TierChangePreview,
} from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { SubscriptionsService } from './subscriptions.service';
import { ChangeSubscriptionTierDto, CreateSubscriptionDto, MySubscriptionsQueryDto, TierChangePreviewQueryDto } from './dto/payments.dto';

/**
 * MR-1: start a monthly subscription. MR-4: the supporter's own list, the priced preview of a tier change,
 * the change itself, cancel and resume (owner checked in the service).
 */
@Controller()
export class SubscriptionsController {
  constructor(private readonly subscriptions: SubscriptionsService) {}

  @Post('subscriptions')
  @UseGuards(SessionGuard)
  create(@Body() dto: CreateSubscriptionDto, @Req() req: AuthRequest): Promise<CreateSubscriptionResponse> {
    return this.subscriptions.create(req.accountId, dto, req.identityDegraded);
  }

  @Get('me/subscriptions')
  @UseGuards(SessionGuard)
  mine(@Query() q: MySubscriptionsQueryDto, @Req() req: AuthRequest): Promise<MySubscriptionsResponse> {
    return this.subscriptions.listMine(req.accountId, q.cursor);
  }

  @Get('subscriptions/:id/tier-change')
  @UseGuards(SessionGuard)
  previewTierChange(@Param('id', ParseUUIDPipe) id: string, @Query() q: TierChangePreviewQueryDto, @Req() req: AuthRequest): Promise<TierChangePreview> {
    return this.subscriptions.previewTierChange(req.accountId, id, q.tierId, req.identityDegraded);
  }

  @Patch('subscriptions/:id')
  @UseGuards(SessionGuard)
  changeTier(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ChangeSubscriptionTierDto, @Req() req: AuthRequest): Promise<ChangeSubscriptionTierResponse> {
    return this.subscriptions.changeTier(req.accountId, id, dto.tierId, dto.prorationDate, req.identityDegraded);
  }

  @Post('subscriptions/:id/cancel')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  cancel(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthRequest): Promise<MySubscriptionItem> {
    return this.subscriptions.cancel(req.accountId, id);
  }

  @Post('subscriptions/:id/resume')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  resume(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthRequest): Promise<MySubscriptionItem> {
    return this.subscriptions.resume(req.accountId, id, req.identityDegraded);
  }
}
