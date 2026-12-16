import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, StreamableFile, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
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
import { RedisService } from '../redis/redis.service';
import { ActionLogService } from '../action-log/action-log.service';
import { exportFilters, parseAdminListQuery } from '../admin-list/admin-list';
import { runAdminExport } from '../admin-list/csv-export';
import { ADJUSTMENTS_SPEC, AdminFinanceService, DISPUTES_SPEC, FREEZES_SPEC, REFUND_REQUESTS_SPEC, TX_SPEC } from './admin-finance.service';
import {
  AdminRefundDto,
  ApproveRefundRequestDto,
  BalanceAdjustmentDto,
  DenyRefundRequestDto,
  FinanceReasonDto,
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
  constructor(
    private readonly finance: AdminFinanceService,
    private readonly redis: RedisService,
    private readonly actionLog: ActionLogService,
  ) {}

  /** The CSV of a list: the section visit is logged first (like the list), then `admin_export` by runAdminExport. */
  private async csv(req: AuthRequest, res: Response, x: { section: Parameters<AdminFinanceService['visited']>[1]; list: string; filename: string; header: string[]; q: Parameters<typeof exportFilters>[0]; data: { total: number; fetchChunk: (skip: number, take: number) => Promise<(string | number | Date | null)[][]> } }): Promise<void> {
    await this.finance.visited(req.accountId, x.section);
    await runAdminExport({ redis: this.redis, actionLog: this.actionLog }, req, res, { list: x.list, filename: x.filename, filters: exportFilters(x.q), total: x.data.total, header: x.header, fetchChunk: x.data.fetchChunk });
  }

  // The section reads log the visit (AD-10, once per admin per 15 minutes and section) before answering.
  @Get('transactions')
  async transactions(@Req() req: AuthRequest, @Query() raw: Record<string, unknown>): Promise<FinanceTransactionsResponse> {
    const q = parseAdminListQuery(raw, TX_SPEC);
    await this.finance.visited(req.accountId, 'transactions');
    return this.finance.transactions(q);
  }

  @Get('transactions/export')
  async transactionsExport(@Req() req: AuthRequest, @Res() res: Response, @Query() raw: Record<string, unknown>): Promise<void> {
    const q = parseAdminListQuery(raw, TX_SPEC);
    await this.csv(req, res, { section: 'transactions', list: 'finance_transactions', filename: 'transactions', header: ['Date', 'Type', 'De', 'À', 'Montant (€)', 'Statut'], q, data: await this.finance.transactionsExport(q) });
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
  async refundRequests(@Req() req: AuthRequest, @Query() raw: Record<string, unknown>): Promise<AdminRefundRequestsResponse> {
    const q = parseAdminListQuery(raw, REFUND_REQUESTS_SPEC);
    await this.finance.visited(req.accountId, 'refund_requests');
    return this.finance.refundRequests(req.accountId, q);
  }

  @Get('refund-requests/export')
  async refundRequestsExport(@Req() req: AuthRequest, @Res() res: Response, @Query() raw: Record<string, unknown>): Promise<void> {
    const q = parseAdminListQuery(raw, REFUND_REQUESTS_SPEC);
    await this.csv(req, res, { section: 'refund_requests', list: 'finance_refund_requests', filename: 'demandes-remboursement', header: ['Demandée le', 'Personne', 'Paiement', 'Montant (€)', 'Motif', 'Statut', 'Décidée le', 'Décidée par', 'Note de décision'], q, data: await this.finance.refundRequestsExport(q) });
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
  async disputes(@Req() req: AuthRequest, @Query() raw: Record<string, unknown>): Promise<FinanceDisputesResponse> {
    const q = parseAdminListQuery(raw, DISPUTES_SPEC);
    await this.finance.visited(req.accountId, 'disputes');
    return this.finance.disputes(q);
  }

  @Get('disputes/export')
  async disputesExport(@Req() req: AuthRequest, @Res() res: Response, @Query() raw: Record<string, unknown>): Promise<void> {
    const q = parseAdminListQuery(raw, DISPUTES_SPEC);
    await this.csv(req, res, { section: 'disputes', list: 'finance_disputes', filename: 'litiges', header: ['Ouvert le', 'Personne', 'Paiement', 'Identifiant du litige', 'Montant (€)', 'Statut', 'Motif du prestataire', 'Échéance', 'Clos le'], q, data: await this.finance.disputesExport(q) });
  }

  @Patch('disputes/:id')
  updateDispute(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateDisputeDto): Promise<FinanceActionResult> {
    return this.finance.updateDispute(req.accountId, id, dto);
  }

  @Get('payout-freezes')
  async freezes(@Req() req: AuthRequest, @Query() raw: Record<string, unknown>): Promise<PayoutFreezesResponse> {
    const q = parseAdminListQuery(raw, FREEZES_SPEC);
    await this.finance.visited(req.accountId, 'payouts');
    return this.finance.freezes(q);
  }

  @Get('payout-freezes/export')
  async freezesExport(@Req() req: AuthRequest, @Res() res: Response, @Query() raw: Record<string, unknown>): Promise<void> {
    const q = parseAdminListQuery(raw, FREEZES_SPEC);
    await this.csv(req, res, { section: 'payouts', list: 'finance_payout_freezes', filename: 'versements-geles', header: ['Gelé le', 'Personne', 'Motif', 'Par'], q, data: await this.finance.freezesExport(q) });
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
  async adjustments(@Req() req: AuthRequest, @Query() raw: Record<string, unknown>): Promise<BalanceAdjustmentsResponse> {
    const q = parseAdminListQuery(raw, ADJUSTMENTS_SPEC);
    await this.finance.visited(req.accountId, 'adjustments');
    return this.finance.adjustments(q);
  }

  @Get('adjustments/export')
  async adjustmentsExport(@Req() req: AuthRequest, @Res() res: Response, @Query() raw: Record<string, unknown>): Promise<void> {
    const q = parseAdminListQuery(raw, ADJUSTMENTS_SPEC);
    await this.csv(req, res, { section: 'adjustments', list: 'finance_adjustments', filename: 'ajustements', header: ['Date', 'Personne', 'Montant (€)', 'Motif', 'Par'], q, data: await this.finance.adjustmentsExport(q) });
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
