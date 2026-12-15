import { Body, Controller, Get, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { PayoutBalance, PayoutMethodResponse, PayoutRow, PayoutsResponse, PayoutVerificationResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { PayoutsService } from './payouts.service';
import { PayoutMethodDto, PayoutsQueryDto, WithdrawDto } from './dto/payments.dto';

/** MR-6 « Versements »: the caller's own balance, payouts and payout method (the session decides whose). */
@Controller('payouts')
export class PayoutsController {
  constructor(private readonly payouts: PayoutsService) {}

  @Get('balance')
  @UseGuards(SessionGuard)
  balance(@Req() req: AuthRequest): Promise<PayoutBalance> {
    return this.payouts.balance(req.accountId);
  }

  @Get()
  @UseGuards(SessionGuard)
  history(@Query() q: PayoutsQueryDto, @Req() req: AuthRequest): Promise<PayoutsResponse> {
    return this.payouts.history(req.accountId, { cursor: q.cursor });
  }

  @Post('withdraw')
  @UseGuards(SessionGuard)
  withdraw(@Body() dto: WithdrawDto, @Req() req: AuthRequest): Promise<PayoutRow> {
    return this.payouts.withdraw(req.accountId, dto.amountCents);
  }

  @Get('method')
  @UseGuards(SessionGuard)
  method(@Req() req: AuthRequest): Promise<PayoutMethodResponse> {
    return this.payouts.method(req.accountId);
  }

  @Patch('method')
  @UseGuards(SessionGuard)
  saveMethod(@Body() dto: PayoutMethodDto, @Req() req: AuthRequest): Promise<PayoutMethodResponse> {
    return this.payouts.saveMethod(req.accountId, dto.iban);
  }

  /** « Terminer la vérification »: the provider's identity check page, made on this explicit request only. */
  @Post('method/verification')
  @UseGuards(SessionGuard)
  startVerification(@Req() req: AuthRequest): Promise<PayoutVerificationResponse> {
    return this.payouts.startVerification(req.accountId);
  }
}
