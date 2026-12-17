import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import type { PublisherHouseResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { PublisherHouseService } from './publisher-house.service';
import { HouseNameChangeDto, HouseNameDecisionDto, UpdatePublisherHouseDto } from './dto/publisher-house.dto';

/** Task 35 « Ma maison »: the session publisher's own house. Verified publishers only (RolesGuard; an admin passes, without a house). */
@Controller('editeur/house')
@UseGuards(SessionGuard, RolesGuard)
@Roles('editor')
export class PublisherHouseController {
  constructor(private readonly house: PublisherHouseService) {}

  @Get()
  get(@Req() req: AuthRequest): Promise<PublisherHouseResponse> {
    return this.house.get(req.accountId);
  }

  @Put()
  update(@Req() req: AuthRequest, @Body() dto: UpdatePublisherHouseDto): Promise<PublisherHouseResponse> {
    return this.house.update(req.accountId, dto);
  }

  @Post('name-change')
  @HttpCode(200)
  requestNameChange(@Req() req: AuthRequest, @Body() dto: HouseNameChangeDto): Promise<PublisherHouseResponse> {
    return this.house.requestNameChange(req.accountId, dto.name);
  }

  @Delete('name-change')
  cancelNameChange(@Req() req: AuthRequest): Promise<PublisherHouseResponse> {
    return this.house.cancelNameChange(req.accountId);
  }
}

/** Task 35: the admin's decision on a house name change, in « Comptes éditeurs ». `:accountId` is the publisher's account. */
@Controller('admin/editor-accounts')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin')
export class PublisherHouseAdminController {
  constructor(private readonly house: PublisherHouseService) {}

  @Post(':accountId/house-name/decision')
  @HttpCode(200)
  decide(@Req() req: AuthRequest, @Param('accountId', ParseUUIDPipe) accountId: string, @Body() dto: HouseNameDecisionDto): Promise<PublisherHouseResponse> {
    return this.house.decideName(accountId, req.accountId, dto);
  }
}
