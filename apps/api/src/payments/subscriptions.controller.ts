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
import { ActionLogService } from '../action-log/action-log.service';

/**
 * MR-1: start a monthly subscription. MR-4: the supporter's own list, the priced preview of a tier change,
 * the change itself, cancel and resume (owner checked in the service).
 */
@Controller()
export class SubscriptionsController {
  constructor(
    private readonly subscriptions: SubscriptionsService,
    private readonly actionLog: ActionLogService, // AD-10: the supporter's cancel, tier change and resume
  ) {}

  /** AD-10: after the change succeeded, on the supported scope (a work, or the creator's account). Best-effort. */
  private async logged<T>(req: AuthRequest, action: 'subscription_cancel' | 'subscription_change' | 'subscription_resume', run: Promise<T>, sub: (r: T) => MySubscriptionItem): Promise<T> {
    const r = await run;
    const s = sub(r);
    await this.actionLog.record({ actorId: req.accountId, action, targetType: s.scope === 'project' ? 'work' : 'account', targetId: s.scopeId });
    return r;
  }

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
    return this.logged(req, 'subscription_change', this.subscriptions.changeTier(req.accountId, id, dto, req.identityDegraded), (r) => r.subscription);
  }

  @Post('subscriptions/:id/cancel')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  cancel(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthRequest): Promise<MySubscriptionItem> {
    return this.logged(req, 'subscription_cancel', this.subscriptions.cancel(req.accountId, id), (r) => r);
  }

  @Post('subscriptions/:id/resume')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  resume(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthRequest): Promise<MySubscriptionItem> {
    return this.logged(req, 'subscription_resume', this.subscriptions.resume(req.accountId, id, req.identityDegraded), (r) => r);
  }
}
