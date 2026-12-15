import { Body, Controller, Delete, Get, HttpCode, HttpException, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import type {
  ContestDetail,
  ContestEntriesResponse,
  ContestEntryCreated,
  ContestEntryFeedback,
  ContestListResponse,
  ContestSubmissionOptions,
} from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { OptionalSessionGuard } from '../auth/guards/optional-session.guard';
import { RedisService } from '../redis/redis.service';
import { ContestsService } from './contests.service';
import { EnterContestDto } from './dto/enter-contest.dto';

const RL_LIMIT = 60; // vote toggles per account per hour
const RL_WINDOW_SECS = 3600;
const num = (v?: string) => (v ? Math.trunc(Number(v)) || undefined : undefined);

/**
 * PUB-7. Reads are public (the optional session only personalises); writes always act as the session
 * account. `GET /contests/active` (the home banner) lives in CatalogController, registered first.
 */
@Controller('contests')
export class ContestsController {
  constructor(
    private readonly service: ContestsService,
    private readonly redis: RedisService,
  ) {}

  @Get()
  @UseGuards(OptionalSessionGuard)
  list(@Req() req: AuthRequest, @Query('status') status?: string, @Query('cursor', new ParseUUIDPipe({ optional: true })) cursor?: string, @Query('limit') limit?: string): Promise<ContestListResponse> {
    return this.service.list({ status, cursor, limit: num(limit), viewerId: req.accountId, identityDegraded: req.identityDegraded ?? false });
  }

  @Get('submission-options')
  @UseGuards(SessionGuard)
  submissionOptions(@Req() req: AuthRequest): Promise<ContestSubmissionOptions> {
    return this.service.submissionOptions(req.accountId);
  }

  @Get(':id')
  @UseGuards(OptionalSessionGuard)
  get(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<ContestDetail> {
    return this.service.get(id, req.accountId, req.identityDegraded ?? false);
  }

  @Post(':id/entries')
  @HttpCode(201)
  @UseGuards(SessionGuard)
  enter(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: EnterContestDto): Promise<ContestEntryCreated> {
    return this.service.enter(req.accountId, id, dto);
  }

  @Get(':id/entries')
  @UseGuards(OptionalSessionGuard)
  entries(
    @Req() req: AuthRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('cursor', new ParseUUIDPipe({ optional: true })) cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<ContestEntriesResponse> {
    return this.service.entries(id, req.accountId, req.identityDegraded ?? false, cursor, num(limit));
  }

  /** AD-9 (owner 2026-12-15): the caller withdraws their entry (one staff added for them included). */
  @Delete(':id/entries/:entryId')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  withdraw(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('entryId', ParseUUIDPipe) entryId: string): Promise<void> {
    return this.service.withdraw(req.accountId, id, entryId);
  }

  @Post(':id/entries/:entryId/vote')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async vote(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('entryId', ParseUUIDPipe) entryId: string): Promise<void> {
    await this.rateLimit(req.accountId);
    await this.service.vote(req.accountId, id, entryId);
  }

  @Delete(':id/entries/:entryId/vote')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async unvote(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('entryId', ParseUUIDPipe) entryId: string): Promise<void> {
    await this.rateLimit(req.accountId);
    await this.service.unvote(req.accountId, id, entryId);
  }

  @Get(':id/entries/:entryId/feedback')
  @UseGuards(SessionGuard)
  feedback(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('entryId', ParseUUIDPipe) entryId: string): Promise<ContestEntryFeedback> {
    return this.service.feedback(req.accountId, id, entryId);
  }

  // Same shape as ReportsController.rateLimit (fail-closed, e2e escape hatch never in prod).
  private async rateLimit(accountId: string): Promise<void> {
    if (process.env['DISABLE_RATE_LIMIT'] === 'true' && process.env['NODE_ENV'] !== 'production') return;
    const key = `rl:contest-vote:${accountId}`;
    let count: number;
    try {
      count = await this.redis.incrOrThrow(key);
    } catch {
      throw new HttpException({ statusCode: 429, message: 'Service temporairement indisponible. Réessayez plus tard.', error: 'RATE_LIMIT_UNAVAILABLE' }, 429);
    }
    if (count === 1) await this.redis.expire(key, RL_WINDOW_SECS);
    if (count > RL_LIMIT) {
      throw new HttpException({ statusCode: 429, message: 'Trop de votes. Réessayez plus tard.', error: 'RATE_LIMITED' }, 429);
    }
  }
}
