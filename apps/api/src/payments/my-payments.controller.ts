import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Query, Req, StreamableFile, UseGuards } from '@nestjs/common';
import type { PaymentDto, PaymentsResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { clientOf } from '../action-log/action-log.service';
import { RefundsService } from './refunds.service';
import { PaymentsQueryDto, RefundRequestBodyDto } from './dto/payments.dto';

/** MR-7 « Mes paiements »: the caller's own payments, receipts and refund requests (the session decides whose). */
@Controller('me/payments')
export class MyPaymentsController {
  constructor(private readonly refunds: RefundsService) {}

  @Get()
  @UseGuards(SessionGuard)
  list(@Query() q: PaymentsQueryDto, @Req() req: AuthRequest): Promise<PaymentsResponse> {
    return this.refunds.list(req.accountId, { cursor: q.cursor });
  }

  /** The receipt PDF, rebuilt from the payment on each download; private, never cached by a proxy. */
  @Get(':id/receipt')
  @UseGuards(SessionGuard)
  @Header('Cache-Control', 'private, no-store')
  async receipt(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthRequest): Promise<StreamableFile> {
    const { fileName, pdf } = await this.refunds.receipt(req.accountId, id);
    return new StreamableFile(pdf, { type: 'application/pdf', disposition: `attachment; filename="${fileName}"`, length: pdf.length });
  }

  @Post(':id/refund-request')
  @UseGuards(SessionGuard)
  requestRefund(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RefundRequestBodyDto, @Req() req: AuthRequest): Promise<PaymentDto> {
    return this.refunds.requestRefund(req.accountId, id, dto, clientOf(req));
  }
}
