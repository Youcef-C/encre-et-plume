import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { SupportTiersResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { OptionalSessionGuard } from '../auth/guards/optional-session.guard';
import { TiersService } from './tiers.service';
import { CreateSupportTierDto, SupportTiersQueryDto, UpdateSupportTierDto } from './dto/payments.dto';

/** MR-1 « Paliers & récompenses »: anyone reads; only the scope owner edits (checked in the service). */
@Controller('support/tiers')
export class TiersController {
  constructor(private readonly tiers: TiersService) {}

  @Get()
  @UseGuards(OptionalSessionGuard)
  list(@Query() q: SupportTiersQueryDto, @Req() req: Partial<AuthRequest>): Promise<SupportTiersResponse> {
    return this.tiers.list(req.accountId, q.scope, q.id, req.identityDegraded);
  }

  @Post()
  @UseGuards(SessionGuard)
  create(@Body() dto: CreateSupportTierDto, @Req() req: AuthRequest): Promise<SupportTiersResponse> {
    return this.tiers.create(req.accountId, dto);
  }

  @Patch(':id')
  @UseGuards(SessionGuard)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateSupportTierDto, @Req() req: AuthRequest): Promise<SupportTiersResponse> {
    return this.tiers.update(req.accountId, id, dto);
  }

  @Delete(':id')
  @UseGuards(SessionGuard)
  remove(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthRequest): Promise<SupportTiersResponse> {
    return this.tiers.remove(req.accountId, id);
  }
}
