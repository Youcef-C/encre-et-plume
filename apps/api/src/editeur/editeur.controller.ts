import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { EditorAccessDto, EditorVerificationRequestDto, TalentsResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { EditeurService } from './editeur.service';
import { VerificationRequestDto } from './dto/verification-request.dto';
import { ShortlistAddDto, TalentsQueryDto } from './dto/talents-query.dto';
import { TalentsService } from './talents.service';

/** PE-1. The class default is verified editors only (RolesGuard: role editor AND verified, from the DB),
 *  so a new route here is gated unless it opts out. Only the two routes an UNVERIFIED editor must reach
 *  to ask for verification opt out, with an empty `@Roles()`; the service re-checks role from the DB. */
@Controller('editeur')
@UseGuards(SessionGuard, RolesGuard)
@Roles('editor')
export class EditeurController {
  constructor(
    private readonly service: EditeurService,
    private readonly talents: TalentsService,
  ) {}

  @Get('access')
  @Roles() // session-only: an unverified editor reads its own status
  access(@Req() req: AuthRequest): Promise<EditorAccessDto> {
    return this.service.access(req.accountId);
  }

  @Post('verification-request')
  @Roles() // session-only: an unverified editor files the request
  request(@Req() req: AuthRequest, @Body() dto: VerificationRequestDto): Promise<EditorVerificationRequestDto> {
    return this.service.request(req.accountId, dto);
  }

  /** PE-2: the talent radar. Class default applies: verified editors only. */
  @Get('talents')
  talentRadar(
    @Req() req: AuthRequest,
    @Query() q: TalentsQueryDto,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ): Promise<TalentsResponse> {
    return this.talents.list(req.accountId, q, page, pageSize);
  }

  /** PE-3: the editor's private shortlist, same row shape and sorts as the radar. */
  @Get('shortlist')
  shortlist(
    @Req() req: AuthRequest,
    @Query() q: TalentsQueryDto,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ): Promise<TalentsResponse> {
    return this.talents.list(req.accountId, q, page, pageSize, { shortlistOnly: true });
  }

  @Post('shortlist')
  async addShortlist(@Req() req: AuthRequest, @Body() dto: ShortlistAddDto): Promise<{ shortlisted: true }> {
    await this.talents.addToShortlist(req.accountId, dto.talentId);
    return { shortlisted: true };
  }

  @Delete('shortlist/:talentId')
  @HttpCode(204)
  async removeShortlist(@Req() req: AuthRequest, @Param('talentId', ParseUUIDPipe) talentId: string): Promise<void> {
    await this.talents.removeFromShortlist(req.accountId, talentId);
  }
}
