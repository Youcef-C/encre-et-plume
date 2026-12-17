import { Controller, Delete, Get, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { ReleaseFollowState, ReleasesResponse } from '@encre-et-plume/shared';
import { OptionalSessionGuard } from '../auth/guards/optional-session.guard';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { BlocksService } from '../blocks/blocks.service';
import { ReleasesService, type ReleasesQuery } from './releases.service';

/** DR-15. Reading is public (the optional session fills `isFollowed` and `scope=mine`); following needs an account. */
@Controller()
export class ReleasesController {
  constructor(
    private readonly releases: ReleasesService,
    private readonly blocks: BlocksService,
  ) {}

  @Get('releases')
  @UseGuards(OptionalSessionGuard)
  async list(@Query() q: ReleasesQuery, @Req() req: AuthRequest): Promise<ReleasesResponse> {
    const { items, contests, truncated } = await this.releases.list(q, req.accountId);
    // MC-10: a blocked pair's works are hidden, as in the catalog; DR-3: so are the series the viewer hid.
    const hc = req.accountId ? await this.blocks.discoveryHidden(req.accountId) : null;
    return { items: hc ? items.filter((i) => !hc.workIds.has(i.workId)) : items, contests, truncated };
  }

  @Get('works/:slug/release-follow')
  @UseGuards(SessionGuard)
  state(@Param('slug') slug: string, @Req() req: AuthRequest): Promise<ReleaseFollowState> {
    return this.releases.state(slug, req.accountId);
  }

  @Post('works/:slug/release-follow')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  follow(@Param('slug') slug: string, @Req() req: AuthRequest): Promise<void> {
    return this.releases.follow(slug, req.accountId);
  }

  @Delete('works/:slug/release-follow')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  unfollow(@Param('slug') slug: string, @Req() req: AuthRequest): Promise<void> {
    return this.releases.unfollow(slug, req.accountId);
  }
}
