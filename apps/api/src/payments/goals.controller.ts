import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { FundingGoalsResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { OptionalSessionGuard } from '../auth/guards/optional-session.guard';
import { GoalsService } from './goals.service';
import { CreateFundingGoalDto, SupportTiersQueryDto, UpdateFundingGoalDto } from './dto/payments.dto';

/** MR-2 « Objectifs de financement »: anyone reads; only the scope owner writes (checked in the service). */
@Controller('support/goals')
export class GoalsController {
  constructor(private readonly goals: GoalsService) {}

  @Get()
  @UseGuards(OptionalSessionGuard)
  list(@Query() q: SupportTiersQueryDto, @Req() req: Partial<AuthRequest>): Promise<FundingGoalsResponse> {
    return this.goals.list(req.accountId, q.scope, q.id, req.identityDegraded);
  }

  @Post()
  @UseGuards(SessionGuard)
  create(@Body() dto: CreateFundingGoalDto, @Req() req: AuthRequest): Promise<FundingGoalsResponse> {
    return this.goals.create(req.accountId, dto);
  }

  @Patch(':id')
  @UseGuards(SessionGuard)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateFundingGoalDto, @Req() req: AuthRequest): Promise<FundingGoalsResponse> {
    return this.goals.update(req.accountId, id, dto);
  }

  @Delete(':id')
  @UseGuards(SessionGuard)
  remove(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthRequest): Promise<FundingGoalsResponse> {
    return this.goals.remove(req.accountId, id);
  }
}
