import { Body, Controller, Get, HttpCode, HttpException, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { CreateReviewResponse, ReviewsResponse } from '@encre-et-plume/shared';
import { OptionalSessionGuard } from '../auth/guards/optional-session.guard';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RedisService } from '../redis/redis.service';
import { CreateReviewDto, ListReviewsQueryDto } from './dto/reviews.dto';
import { ReviewsService } from './reviews.service';

const RL_LIMIT = 20; // reviews written or edited per account per hour
const RL_WINDOW_SECS = 3600;

/** PUB-3: reading is public; writing needs a session, the author is always the session account. */
@Controller('works/:workId/reviews')
export class ReviewsController {
  constructor(
    private readonly service: ReviewsService,
    private readonly redis: RedisService,
  ) {}

  @Get()
  @UseGuards(OptionalSessionGuard)
  list(@Req() req: AuthRequest, @Param('workId', ParseUUIDPipe) workId: string, @Query() q: ListReviewsQueryDto): Promise<ReviewsResponse> {
    return this.service.list(req.accountId, workId, q.cursor, req.identityDegraded);
  }

  @Post()
  @UseGuards(SessionGuard)
  @HttpCode(200) // create or update: one review per person
  async upsert(@Req() req: AuthRequest, @Param('workId', ParseUUIDPipe) workId: string, @Body() dto: CreateReviewDto): Promise<CreateReviewResponse> {
    await this.rateLimit(`review:${req.accountId}`);
    return this.service.upsert(req.accountId, workId, dto, req.identityDegraded);
  }

  // Same shape as CommentsController.rateLimit (fail-closed, e2e escape hatch never in prod).
  private async rateLimit(key: string): Promise<void> {
    if (process.env['DISABLE_RATE_LIMIT'] === 'true' && process.env['NODE_ENV'] !== 'production') return;
    let count: number;
    try {
      count = await this.redis.incrOrThrow(`rl:${key}`);
    } catch {
      throw new HttpException({ statusCode: 429, message: 'Service temporairement indisponible. Réessayez plus tard.', error: 'RATE_LIMIT_UNAVAILABLE' }, 429);
    }
    if (count === 1) await this.redis.expire(`rl:${key}`, RL_WINDOW_SECS);
    if (count > RL_LIMIT) {
      throw new HttpException({ statusCode: 429, message: 'Trop d’avis envoyés. Réessayez plus tard.', error: 'RATE_LIMITED' }, 429);
    }
  }
}
