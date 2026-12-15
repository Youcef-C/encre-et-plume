import { Controller, HttpCode, NotFoundException, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { PaymentEventsService } from './payment-events.service';
import { SubscriptionsService } from './subscriptions.service';
import { DonationsService } from './donations.service';

@Controller()
export class WebhooksController {
  constructor(
    private readonly events: PaymentEventsService,
    private readonly subscriptions: SubscriptionsService,
    private readonly donations: DonationsService,
  ) {}

  /**
   * Stripe → us. No session: the signature over the RAW body (main.ts `rawBody: true`) is the
   * authentication. Stores + enqueues only, so the 2xx goes back fast; a 400 on a bad signature.
   */
  @Post('webhooks/stripe')
  @HttpCode(200)
  async stripe(@Req() req: Request & { rawBody?: Buffer }): Promise<{ received: true }> {
    await this.events.ingest(req.rawBody, req.headers['stripe-signature'] as string | undefined);
    return { received: true };
  }

  /**
   * The « paiement simulé » page's confirm (`:session` = the open checkout of a donation, MR-3, or of a
   * subscription, MR-1) — 404 whenever a real provider is configured.
   */
  @Post('payments/simulated/:session/pay')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async paySimulated(@Param('session') session: string, @Req() req: AuthRequest): Promise<void> {
    if (!/^cs_sim_[0-9a-f-]{36}$/.test(session)) throw new NotFoundException('Paiement introuvable ou expiré.');
    if (await this.donations.paySimulated(req.accountId, session)) return;
    return this.subscriptions.paySimulated(req.accountId, session);
  }
}
