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
  PayoutProjection,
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

  // The section reads log the visit (AD-10, once per admin per 15 minutes and section) before answering.
  @Get('transactions')
  async transactions(@Req() req: AuthRequest, @Query() q: FinanceTransactionsQueryDto): Promise<FinanceTransactionsResponse> {
    await this.finance.visited(req.accountId, 'transactions');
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
  async receipt(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<StreamableFile> {
    const { fileName, pdf } = await this.finance.receipt(req.accountId, id);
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
  async refundRequests(@Req() req: AuthRequest, @Query() q: RefundRequestsQueryDto): Promise<AdminRefundRequestsResponse> {
    await this.finance.visited(req.accountId, 'refund_requests');
    return this.finance.refundRequests(req.accountId, q);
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
  async disputes(@Req() req: AuthRequest, @Query() q: DisputesQueryDto): Promise<FinanceDisputesResponse> {
    await this.finance.visited(req.accountId, 'disputes');
    return this.finance.disputes(q);
  }

  @Patch('disputes/:id')
  updateDispute(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateDisputeDto): Promise<FinanceActionResult> {
    return this.finance.updateDispute(req.accountId, id, dto);
  }

  @Get('payout-freezes')
  async freezes(@Req() req: AuthRequest, @Query() q: FinancePageQueryDto): Promise<PayoutFreezesResponse> {
    await this.finance.visited(req.accountId, 'payouts');
    return this.finance.freezes(q);
  }

  @Get('payout-projection')
  projection(): Promise<PayoutProjection> {
    return this.finance.projection();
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
  async adjustments(@Req() req: AuthRequest, @Query() q: AdjustmentsQueryDto): Promise<BalanceAdjustmentsResponse> {
    await this.finance.visited(req.accountId, 'adjustments');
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
