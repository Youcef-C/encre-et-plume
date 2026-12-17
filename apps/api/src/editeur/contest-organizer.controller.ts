import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { OrganizerContestDto, OrganizerContestsResponse, OrganizerEntriesResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { ContestOrganizerService, type ContestActor } from './contest-organizer.service';
import { CommentEntryDto, ContestBriefDto, DecideEntryDto, RankingDto } from './dto/contest-organizer.dto';

/** PE-6. Verified editors (and admins, who pass every role gate) only, no opt-out. The organizer is always the session account: a body never names one. */
@Controller('editeur/contests')
@UseGuards(SessionGuard, RolesGuard)
@Roles('editor')
export class ContestOrganizerController {
  constructor(private readonly service: ContestOrganizerService) {}

  private actor = (req: AuthRequest): ContestActor => ({ accountId: req.accountId, organizerId: req.accountId });

  @Get()
  list(@Req() req: AuthRequest, @Query('cursor', new ParseUUIDPipe({ optional: true })) cursor?: string): Promise<OrganizerContestsResponse> {
    return this.service.list(this.actor(req), cursor);
  }

  @Post()
  create(@Req() req: AuthRequest, @Body() dto: ContestBriefDto): Promise<OrganizerContestDto> {
    return this.service.create(this.actor(req), dto);
  }

  @Get(':id')
  get(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<OrganizerContestDto> {
    return this.service.get(this.actor(req), id);
  }

  @Put(':id')
  update(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ContestBriefDto): Promise<OrganizerContestDto> {
    return this.service.update(this.actor(req), id, dto);
  }

  /** AD-9: an editor's « Publier » submits the contest for the staff's approval (pending until approved). */
  @Post(':id/publish')
  @HttpCode(200)
  publish(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<OrganizerContestDto> {
    return this.service.submit(this.actor(req), id);
  }

  @Get(':id/entries')
  entries(
    @Req() req: AuthRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('cursor', new ParseUUIDPipe({ optional: true })) cursor?: string,
    @Query('type') type?: string,
    @Query('accepted') accepted?: string,
  ): Promise<OrganizerEntriesResponse> {
    return this.service.entries(this.actor(req), id, { cursor, type, accepted }, req.identityDegraded ?? false);
  }

  @Patch(':id/entries/:entryId')
  @HttpCode(204)
  decide(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('entryId', ParseUUIDPipe) entryId: string, @Body() dto: DecideEntryDto): Promise<void> {
    return this.service.decide(this.actor(req), id, entryId, dto);
  }

  @Post(':id/entries/:entryId/comments')
  @HttpCode(204)
  comment(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('entryId', ParseUUIDPipe) entryId: string, @Body() dto: CommentEntryDto): Promise<void> {
    return this.service.comment(this.actor(req), id, entryId, dto);
  }

  @Put(':id/ranking')
  @HttpCode(204)
  ranking(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RankingDto): Promise<void> {
    return this.service.setRanking(this.actor(req), id, dto);
  }

  @Post(':id/results')
  @HttpCode(204)
  results(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.service.publishResults(this.actor(req), id);
  }
}
