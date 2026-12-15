import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { AdminContestCounts, AdminContestDto, AdminContestsResponse, OrganizerContestDto } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { ContestJudgingService } from './contest-judging.service';
import { ContestBriefDto, ContestStatusDto } from './dto/contest-organizer.dto';

/** AD-9: staff (maintainer, admin; role read from the DB by RolesGuard) run platform contests and moderate every contest. Each decision is audited by the organizer service. */
@Controller('admin/contests')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin', 'maintainer')
export class AdminContestsController {
  constructor(private readonly service: ContestJudgingService) {}

  /** `status=pending`: the editors' contests waiting for approval (AD-9 « Approuver »). */
  @Get()
  list(@Query('cursor', new ParseUUIDPipe({ optional: true })) cursor?: string, @Query('status') status?: string): Promise<AdminContestsResponse> {
    return this.service.adminList(cursor, status);
  }

  @Get('counts')
  counts(): Promise<AdminContestCounts> {
    return this.service.adminCounts();
  }

  @Post()
  create(@Req() req: AuthRequest, @Body() dto: ContestBriefDto): Promise<OrganizerContestDto> {
    return this.service.adminCreate(req.accountId, dto);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<AdminContestDto> {
    return this.service.adminGet(id);
  }

  @Put(':id')
  update(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ContestBriefDto): Promise<OrganizerContestDto> {
    return this.service.adminUpdate(req.accountId, id, dto);
  }

  @Patch(':id')
  status(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ContestStatusDto): Promise<AdminContestDto> {
    return this.service.setStatus(req.accountId, id, dto.status, dto.reason, dto.submittedAt);
  }
}
