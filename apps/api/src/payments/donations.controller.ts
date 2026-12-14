import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { CreateDonationResponse, DonationItem, DonationsResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { DonationsService } from './donations.service';
import { CreateDonationDto, DonationsQueryDto, ThankDonationDto } from './dto/payments.dto';

/** MR-3: any signed-in account donates; only the scope owner lists its donations and thanks donors (service-checked). */
@Controller('donations')
export class DonationsController {
  constructor(private readonly donations: DonationsService) {}

  @Post()
  @UseGuards(SessionGuard)
  create(@Body() dto: CreateDonationDto, @Req() req: AuthRequest): Promise<CreateDonationResponse> {
    return this.donations.create(req.accountId, dto, req.identityDegraded);
  }

  @Get()
  @UseGuards(SessionGuard)
  list(@Query() q: DonationsQueryDto, @Req() req: AuthRequest): Promise<DonationsResponse> {
    return this.donations.list(req.accountId, q);
  }

  @Post(':id/thank')
  @UseGuards(SessionGuard)
  thank(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ThankDonationDto, @Req() req: AuthRequest): Promise<DonationItem> {
    return this.donations.thank(req.accountId, id, dto.message);
  }
}
