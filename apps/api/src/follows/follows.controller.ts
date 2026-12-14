import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { FollowersResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { OptionalSessionGuard } from '../auth/guards/optional-session.guard';
import { FollowsService } from './follows.service';
import { FollowDto } from './dto/follow.dto';

/** PUB-4. The follower is always the session account, never a client field. */
@Controller()
export class FollowsController {
  constructor(private readonly service: FollowsService) {}

  @Post('follows')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async follow(@Req() req: AuthRequest, @Body() dto: FollowDto): Promise<void> {
    await this.service.follow(req.accountId, dto.creatorId);
  }

  @Delete('follows')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async unfollow(@Req() req: AuthRequest, @Body() dto: FollowDto): Promise<void> {
    await this.service.unfollow(req.accountId, dto.creatorId);
  }

  /** Public; the optional session only fills `isFollowing`. */
  @Get('creators/:id/followers')
  @UseGuards(OptionalSessionGuard)
  list(
    @Req() req: AuthRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('cursor', new ParseUUIDPipe({ optional: true })) cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<FollowersResponse> {
    return this.service.list(id, req.accountId, cursor, limit ? Number(limit) || undefined : undefined);
  }
}
