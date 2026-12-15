import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Patch, Post, Query, Req, StreamableFile, UseGuards } from '@nestjs/common';
import type {
  AdminRefundRequestsResponse,
  BalanceAdjustmentsResponse,
  FinanceActionResult,
  FinanceCounts,
  FinanceDisputesResponse,
  FinancePaymentDetail,
  FinancePayoutDetail,
  FinanceTransactionsResponse,
  FinanceUserSummary,
  PayoutFreezesResponse,
} from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { AdminFinanceService } from './admin-finance.service';
import {
  AdjustmentsQueryDto,
  AdminRefundDto,
  ApproveRefundRequestDto,
  BalanceAdjustmentDto,
  DenyRefundRequestDto,
  DisputesQueryDto,
  FinancePageQueryDto,
  FinanceReasonDto,
  FinanceTransactionsQueryDto,
  RefundRequestsQueryDto,
  UpdateDisputeDto,
} from './dto/admin-finance.dto';

/**
 * AD-12 « Finances »: ADMIN ONLY, every route (the rédaction staff never sees financial data). RolesGuard re-reads the
 * role from the database on each request; a client role claim is never trusted.
 */
@Controller('admin/finance')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin')
export class AdminFinanceController {
  constructor(private readonly finance: AdminFinanceService) {}

  @Get('transactions')
  transactions(@Query() q: FinanceTransactionsQueryDto): Promise<FinanceTransactionsResponse> {
    return this.finance.transactions(q);
  }

  @Get('counts')
  counts(): Promise<FinanceCounts> {
    return this.finance.counts();
  }

  @Get('payments/:id')
  payment(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<FinancePaymentDetail> {
    return this.finance.paymentDetail(req.accountId, id);
  }

  @Get('payments/:id/receipt')
  @Header('Cache-Control', 'private, no-store')
  async receipt(@Param('id', ParseUUIDPipe) id: string): Promise<StreamableFile> {
    const { fileName, pdf } = await this.finance.receipt(id);
    return new StreamableFile(pdf, { type: 'application/pdf', disposition: `attachment; filename="${fileName}"`, length: pdf.length });
  }

  @Post('payments/:id/refund')
  refund(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AdminRefundDto): Promise<FinanceActionResult> {
    return this.finance.refund(req.accountId, id, dto);
  }

  @Get('payouts/:id')
  payout(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<FinancePayoutDetail> {
    return this.finance.payoutDetail(req.accountId, id);
  }

  @Get('users/:id/summary')
  summary(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<FinanceUserSummary> {
    return this.finance.summary(req.accountId, id);
  }

  @Get('refund-requests')
  refundRequests(@Query() q: RefundRequestsQueryDto): Promise<AdminRefundRequestsResponse> {
    return this.finance.refundRequests(q);
  }

  @Post('refund-requests/:id/approve')
  approve(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ApproveRefundRequestDto): Promise<FinanceActionResult> {
    return this.finance.approve(req.accountId, id, dto);
  }

  @Post('refund-requests/:id/deny')
  deny(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DenyRefundRequestDto): Promise<FinanceActionResult> {
    return this.finance.deny(req.accountId, id, dto);
  }

  @Get('disputes')
  disputes(@Query() q: DisputesQueryDto): Promise<FinanceDisputesResponse> {
    return this.finance.disputes(q);
  }

  @Patch('disputes/:id')
  updateDispute(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateDisputeDto): Promise<FinanceActionResult> {
    return this.finance.updateDispute(req.accountId, id, dto);
  }

  @Get('payout-freezes')
  freezes(@Query() q: FinancePageQueryDto): Promise<PayoutFreezesResponse> {
    return this.finance.freezes(q);
  }

  @Post('creators/:id/payout-freeze')
  freeze(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: FinanceReasonDto): Promise<FinanceActionResult> {
    return this.finance.freeze(req.accountId, id, dto);
  }

  @Post('creators/:id/payout-unfreeze')
  unfreeze(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: FinanceReasonDto): Promise<FinanceActionResult> {
    return this.finance.unfreeze(req.accountId, id, dto);
  }

  @Get('adjustments')
  adjustments(@Query() q: AdjustmentsQueryDto): Promise<BalanceAdjustmentsResponse> {
    return this.finance.adjustments(q);
  }

  @Post('creators/:id/adjustments')
  adjust(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: BalanceAdjustmentDto): Promise<FinanceActionResult> {
    return this.finance.adjust(req.accountId, id, dto);
  }

  @Post('subscriptions/:id/cancel')
  cancelSubscription(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: FinanceReasonDto): Promise<FinanceActionResult> {
    return this.finance.cancelSubscription(req.accountId, id, dto);
  }
}
