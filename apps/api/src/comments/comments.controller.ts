import { Body, Controller, Delete, Get, HttpCode, HttpException, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { CommentDto, CommentHeartResponse, CommentsResponse, ModerationResponse } from '@encre-et-plume/shared';
import { OptionalSessionGuard } from '../auth/guards/optional-session.guard';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RedisService } from '../redis/redis.service';
import { CommentsService } from './comments.service';
import { CreateCommentDto, ListCommentsQueryDto, ModerationDto } from './dto/comments.dto';

const RL_LIMIT = 30; // comments per account per hour
const RL_WINDOW_SECS = 3600;

/** PUB-2: reading is public; posting and hearting need a session, the actor is always the session account. */
@Controller('comments')
export class CommentsController {
  constructor(
    private readonly service: CommentsService,
    private readonly redis: RedisService,
  ) {}

  @Get()
  @UseGuards(OptionalSessionGuard)
  list(@Req() req: AuthRequest, @Query() q: ListCommentsQueryDto): Promise<CommentsResponse> {
    return this.service.list(req.accountId, q, req.identityDegraded);
  }

  @Post()
  @UseGuards(SessionGuard)
  @HttpCode(201)
  async create(@Req() req: AuthRequest, @Body() dto: CreateCommentDto): Promise<CommentDto> {
    await this.rateLimit(`comment:${req.accountId}`);
    return this.service.create(req.accountId, dto);
  }

  /** AD-5: staff or an owner of the work (checked in the service from the DB, never a client claim). */
  @Patch(':id')
  @UseGuards(SessionGuard)
  moderate(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ModerationDto): Promise<ModerationResponse> {
    return this.service.moderate(req.accountId, id, dto.action);
  }

  @Post(':id/heart')
  @UseGuards(SessionGuard)
  @HttpCode(200)
  heart(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<CommentHeartResponse> {
    return this.service.heart(req.accountId, id, true);
  }

  @Delete(':id/heart')
  @UseGuards(SessionGuard)
  unheart(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<CommentHeartResponse> {
    return this.service.heart(req.accountId, id, false);
  }

  // Same shape as ReportsController.rateLimit (fail-closed, e2e escape hatch never in prod).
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
      throw new HttpException({ statusCode: 429, message: 'Trop de commentaires envoyés. Réessayez plus tard.', error: 'RATE_LIMITED' }, 429);
    }
  }
}
