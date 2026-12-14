import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { RightsLocationResponse, RightsResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RightsService } from './rights.service';
import { RightsConsentDto, UpdateRightsDto } from './dto/rights.dto';

/** CS-11 « Droits & licence » (Gérer le groupe). Authz in the service: members read, leadership edits, consent is self. */
@Controller('projects')
@UseGuards(SessionGuard)
export class RightsController {
  constructor(private readonly rights: RightsService) {}

  @Get(':slug/rights')
  get(@Req() req: AuthRequest, @Param('slug') slug: string): Promise<RightsResponse> {
    return this.rights.get(req.accountId, slug);
  }

  /** New terms = a new version; every consent goes back to « En attente ». */
  @Patch(':slug/rights')
  update(@Req() req: AuthRequest, @Param('slug') slug: string, @Body() dto: UpdateRightsDto): Promise<RightsResponse> {
    return this.rights.update(req.accountId, slug, dto);
  }

  /** The caller accepts the version they read. */
  @Post(':slug/rights/consent')
  @HttpCode(200)
  consent(@Req() req: AuthRequest, @Param('slug') slug: string, @Body() dto: RightsConsentDto): Promise<RightsResponse> {
    return this.rights.consent(req.accountId, slug, dto);
  }
}

/** CS-11: where a rights notification opens (its refId is the agreement). Members only, the same 404 otherwise. */
@Controller('rights')
@UseGuards(SessionGuard)
export class RightsLocationController {
  constructor(private readonly rights: RightsService) {}

  @Get(':id/location')
  location(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<RightsLocationResponse> {
    return this.rights.location(req.accountId, id);
  }
}
