import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { ContestRankingResponse, ContestReviewersResponse, OrganizerContestDto, OrganizerEntriesResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { ContestJudgingService } from './contest-judging.service';
import { ContestOrganizerService } from './contest-organizer.service';
import { AddReviewerDto, CommentEntryDto, DecideEntryDto, RankingDto, ScoresDto } from './dto/contest-organizer.dto';

/**
 * AD-9: judging, for anyone who judges THIS contest (owning editor, staff, appointed reviewer). The guard is the
 * session only: the right to act is checked per contest by `actorFor`, from the DB, never from a global role.
 * Paths sit under `judging/` because `GET contests/:id/entries` is already the public participations list.
 */
@Controller('contests/:id')
@UseGuards(SessionGuard)
export class ContestJudgingController {
  constructor(
    private readonly judging: ContestJudgingService,
    private readonly organizer: ContestOrganizerService,
  ) {}

  @Get('judging')
  async contest(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<OrganizerContestDto> {
    return this.organizer.get(await this.judging.actorFor(req.accountId, id), id);
  }

  @Get('judging/entries')
  async entries(
    @Req() req: AuthRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('cursor', new ParseUUIDPipe({ optional: true })) cursor?: string,
    @Query('type') type?: string,
    @Query('accepted') accepted?: string,
  ): Promise<OrganizerEntriesResponse> {
    return this.organizer.entries(await this.judging.actorFor(req.accountId, id), id, { cursor, type, accepted }, req.identityDegraded ?? false);
  }

  /** Accept, or disqualify with a reason (the story's DELETE, kept as a reversible, audited decision). */
  @Patch('judging/entries/:entryId')
  @HttpCode(204)
  async decide(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('entryId', ParseUUIDPipe) entryId: string, @Body() dto: DecideEntryDto): Promise<void> {
    return this.organizer.decide(await this.judging.actorFor(req.accountId, id), id, entryId, dto);
  }

  @Post('judging/entries/:entryId/comments')
  @HttpCode(204)
  async comment(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('entryId', ParseUUIDPipe) entryId: string, @Body() dto: CommentEntryDto): Promise<void> {
    return this.organizer.comment(await this.judging.actorFor(req.accountId, id), id, entryId, dto);
  }

  /** Upserts this reviewer's scores only. */
  @Put('judging/entries/:entryId/scores')
  @HttpCode(204)
  async score(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('entryId', ParseUUIDPipe) entryId: string, @Body() dto: ScoresDto): Promise<void> {
    const scores = Object.fromEntries(dto.scores.map((s) => [s.criterion, s.value]));
    return this.organizer.score(await this.judging.actorFor(req.accountId, id), id, entryId, scores);
  }

  @Get('judging/ranking')
  async ranking(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<ContestRankingResponse> {
    return this.organizer.leaderboard(await this.judging.actorFor(req.accountId, id), id);
  }

  /** Designate winners from the ranking (the organizer's PE-6 rank assignment). */
  @Put('judging/ranking')
  @HttpCode(204)
  async designate(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RankingDto): Promise<void> {
    return this.organizer.setRanking(await this.judging.actorFor(req.accountId, id), id, dto);
  }

  @Get('reviewers')
  reviewers(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<ContestReviewersResponse> {
    return this.judging.reviewers(req.accountId, id);
  }

  @Post('reviewers')
  @HttpCode(204)
  addReviewer(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AddReviewerDto): Promise<void> {
    return this.judging.addReviewer(req.accountId, id, dto.accountId);
  }

  @Delete('reviewers/:accountId')
  @HttpCode(204)
  removeReviewer(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('accountId', ParseUUIDPipe) accountId: string): Promise<void> {
    return this.judging.removeReviewer(req.accountId, id, accountId);
  }
}
