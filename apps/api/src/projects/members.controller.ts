import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { GroupMembersResponse, GroupProposalLocationResponse, SplitHistoryResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { MembersService } from './members.service';
import { GroupProposalConsentDto, UpdateGroupMemberDto, UpdateRevenueSplitDto } from './dto/member.dto';

/**
 * CS-10 "Gérer le groupe". Project-scoped routes live on /projects/:slug (workspace idiom); the
 * per-member routes live on /members/:id (`:id` = the WorkCreator row). Authz is enforced in the
 * service: reads are member-gated, every mutation is leader/co-leader-only.
 */
@Controller('projects')
@UseGuards(SessionGuard)
export class GroupMembersController {
  constructor(private readonly members: MembersService) {}

  /** The whole group: members (roles, permissions, shares), pending invitations, viewer flags. */
  @Get(':slug/members')
  list(@Req() req: AuthRequest, @Param('slug') slug: string): Promise<GroupMembersResponse> {
    return this.members.getMembers(req.accountId, slug);
  }

  /** PROPOSES a whole split (exactly the member set, total 100 %): applied at once, or when the members it reduces accept. */
  @Patch(':slug/revenue-split')
  updateSplit(
    @Req() req: AuthRequest,
    @Param('slug') slug: string,
    @Body() dto: UpdateRevenueSplitDto,
  ): Promise<GroupMembersResponse> {
    return this.members.updateRevenueSplit(req.accountId, slug, dto);
  }

  /** « Historique des parts »: the append-only split versions, newest first; `before` = the oldest of the previous page. */
  @Get(':slug/revenue-split/history')
  splitHistory(@Req() req: AuthRequest, @Param('slug') slug: string, @Query('before') before?: string): Promise<SplitHistoryResponse> {
    const n = before === undefined ? undefined : Number(before);
    if (n !== undefined && !(Number.isInteger(n) && n > 0)) throw new BadRequestException('Version invalide.');
    return this.members.splitHistory(req.accountId, slug, n);
  }

  /** Accept or refuse a pending proposal (a split, a leader's demotion or removal). */
  @Post(':slug/proposals/:id/consent')
  @HttpCode(200)
  answer(
    @Req() req: AuthRequest,
    @Param('slug') slug: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: GroupProposalConsentDto,
  ): Promise<GroupMembersResponse> {
    return this.members.answerProposal(req.accountId, slug, id, dto.action);
  }

  /** The proposer withdraws their pending proposal. */
  @Post(':slug/proposals/:id/withdraw')
  @HttpCode(200)
  withdraw(@Req() req: AuthRequest, @Param('slug') slug: string, @Param('id', ParseUUIDPipe) id: string): Promise<GroupMembersResponse> {
    return this.members.withdrawProposal(req.accountId, slug, id);
  }
}

/** CS-10: where a consent request notification opens (its refId is the proposal). Members only, else 404. */
@Controller('group-proposals')
@UseGuards(SessionGuard)
export class GroupProposalLocationController {
  constructor(private readonly members: MembersService) {}

  @Get(':id/location')
  location(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<GroupProposalLocationResponse> {
    return this.members.proposalLocation(req.accountId, id);
  }
}

@Controller('members')
@UseGuards(SessionGuard)
export class MembersController {
  constructor(private readonly members: MembersService) {}

  /** Change a member's group role and/or permission toggles. Returns the refreshed group. */
  @Patch(':id')
  update(@Req() req: AuthRequest, @Param('id') id: string, @Body() dto: UpdateGroupMemberDto): Promise<GroupMembersResponse> {
    return this.members.updateMember(req.accountId, id, dto);
  }

  /** Revoke a member (retired, never deleted; their share goes to the owner for the future). A leader: a proposal. */
  @Delete(':id')
  revoke(@Req() req: AuthRequest, @Param('id') id: string): Promise<GroupMembersResponse> {
    return this.members.revokeMember(req.accountId, id);
  }
}
