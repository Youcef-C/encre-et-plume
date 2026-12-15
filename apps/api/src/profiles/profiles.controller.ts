import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { ProfileResponse, PortfolioItemResponse, ProfileCollectionsResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { OptionalSessionGuard } from '../auth/guards/optional-session.guard';
import { ProfilesService } from './profiles.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { ActionLogService } from '../action-log/action-log.service';

@Controller('profiles')
export class ProfilesController {
  constructor(
    private readonly profilesService: ProfilesService,
    private readonly actionLog: ActionLogService, // AD-10
  ) {}

  /** Public — OptionalSessionGuard so a signed-in viewer gets MC-10 directional block flags. */
  @Get(':slug')
  @UseGuards(OptionalSessionGuard)
  getBySlug(@Param('slug') slug: string, @Req() req: AuthRequest): Promise<ProfileResponse> {
    return this.profilesService.getBySlug(slug, req.accountId);
  }

  /** Public — OptionalSessionGuard so a blocked-pair viewer gets an empty portfolio (D8c). */
  @Get(':slug/portfolio')
  @UseGuards(OptionalSessionGuard)
  getPortfolio(@Param('slug') slug: string, @Req() req: AuthRequest): Promise<PortfolioItemResponse[]> {
    return this.profilesService.getPortfolio(slug, req.accountId);
  }

  /** Public — DR-12: the account's collections + standalone illustrations (profile grouped section). */
  @Get(':slug/collections')
  getCollections(@Param('slug') slug: string): Promise<ProfileCollectionsResponse> {
    return this.profilesService.getCollections(slug);
  }

  /** Owner-only: session account edits their own row — no slug needed (D1). */
  @UseGuards(SessionGuard)
  @Patch('me')
  async updateMine(
    @Req() req: AuthRequest,
    @Body() dto: UpdateProfileDto,
  ): Promise<ProfileResponse> {
    const profile = await this.profilesService.updateMine(req.accountId, dto);
    await this.actionLog.record({ actorId: req.accountId, action: 'profile_update' });
    return profile;
  }
}
