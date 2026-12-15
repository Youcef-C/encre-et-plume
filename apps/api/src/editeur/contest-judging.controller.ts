import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { ContestRankingResponse, ContestReviewersResponse, ContestSubmissionOptions, EntryScoresResponse, OrganizerContestDto, OrganizerEntriesResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { ContestJudgingService } from './contest-judging.service';
import { ContestOrganizerService } from './contest-organizer.service';
import { ContestsService } from '../contests/contests.service';
import { AddEntryDto, AddReviewerDto, CommentEntryDto, DecideEntryDto, RankingDto, VotingDto } from './dto/contest-organizer.dto';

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
    private readonly contests: ContestsService,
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

  /** Per-juror scores and the mean: the owning editor and staff only. */
  @Get('judging/entries/:entryId/scores')
  async scores(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('entryId', ParseUUIDPipe) entryId: string): Promise<EntryScoresResponse> {
    return this.organizer.entryScores(await this.judging.actorFor(req.accountId, id, 'operate'), id, entryId);
  }

  /** Staff only: the public works and illustrations a named creator could be entered with. */
  @Get('judging/submission-options')
  async options(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Query('creatorId', ParseUUIDPipe) creatorId: string): Promise<ContestSubmissionOptions> {
    await this.judging.actorFor(req.accountId, id, 'staff');
    return this.contests.submissionOptions(creatorId, { accountId: req.accountId, identityDegraded: req.identityDegraded ?? false });
  }

  /** Staff only: add an existing public work or illustration of a named creator as an entry. */
  @Post('judging/entries')
  @HttpCode(204)
  async addEntry(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AddEntryDto): Promise<void> {
    return this.organizer.addEntry(await this.judging.actorFor(req.accountId, id, 'staff'), id, dto, req.identityDegraded ?? false);
  }

  /** Public voting on or off, and its weight in the ranking, while the contest is live (audited). */
  @Patch('judging/voting')
  @HttpCode(204)
  async voting(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VotingDto): Promise<void> {
    return this.organizer.setVoting(await this.judging.actorFor(req.accountId, id, 'operate'), id, dto);
  }

  @Get('judging/ranking')
  async ranking(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<ContestRankingResponse> {
    return this.organizer.leaderboard(await this.judging.actorFor(req.accountId, id), id, req.identityDegraded ?? false);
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
