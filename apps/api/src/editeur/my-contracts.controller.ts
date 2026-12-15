import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Query, Req, UseGuards } from '@nestjs/common';
import type { ContractDto, ContractsResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { ContractsService } from './contracts.service';
import { UpdateContractStatusDto } from './dto/contracts.dto';

/** PE-4, the talent side: the contract proposals addressed to the signed-in account. Session only (any account
 *  can be a talent); every read and move is scoped to talentId = caller, someone else's proposal is a 404. */
@Controller('me/contracts')
@UseGuards(SessionGuard)
export class MyContractsController {
  constructor(private readonly contracts: ContractsService) {}

  @Get()
  list(@Req() req: AuthRequest, @Query('page') page?: string): Promise<ContractsResponse> {
    return this.contracts.list('talent', req.accountId, page);
  }

  /** The talent's answer: negotiation, signed (their acceptance) or declined. */
  @Patch(':id')
  move(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateContractStatusDto): Promise<ContractDto> {
    return this.contracts.transition(id, req.accountId, 'talent', dto.status);
  }
}
