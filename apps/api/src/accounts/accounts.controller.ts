import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { AccountSearchResponse, AccountSummary, AdminUsersResponse, BirthdateResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { AccountsService } from './accounts.service';
import { BansService } from './bans.service';
import { BanDto, UnbanDto } from './dto/ban.dto';
import { UpdateRoleDto } from './dto/update-role.dto';
import { ListUsersQueryDto } from './dto/list-users-query.dto';
import { UpdatePreferencesDto } from './dto/update-preferences.dto';
import { SetAvatarDto } from './dto/set-avatar.dto';
import { UpdateBirthdateDto } from './dto/update-birthdate.dto';
import { ActionLogService } from '../action-log/action-log.service';

@Controller('accounts')
@UseGuards(SessionGuard, RolesGuard)
export class AccountsController {
  constructor(
    private readonly accountsService: AccountsService,
    private readonly actionLog: ActionLogService, // AD-10
  ) {}

  // MC-13: reachable-user search for the group pickers. No @Roles → any authenticated user (readers
  // included). Caller is always the session account, never a client field; `q` is trimmed/bounded in
  // the service. Declared before the `:id/role` param route so the static path isn't shadowed.
  @Get('search')
  search(@Req() req: AuthRequest, @Query('q') q?: string): Promise<AccountSearchResponse> {
    return this.accountsService.search(req.accountId, q as string);
  }

  @Patch(':id/role')
  @Roles('admin')
  updateRole(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() dto: UpdateRoleDto,
  ): Promise<AccountSummary> {
    return this.accountsService.updateRole(id, dto.role, req.accountId, dto.reason);
  }

  // No @Roles() — RolesGuard passes when no decorator; SessionGuard ensures auth.
  // accountId comes from session, never a path param: own-only is structural.
  @Patch('me/preferences')
  async updatePreferences(
    @Req() req: AuthRequest,
    @Body() dto: UpdatePreferencesDto,
  ): Promise<AccountSummary> {
    const summary = await this.accountsService.updatePreferences(req.accountId, dto);
    await this.actionLog.record({ actorId: req.accountId, action: 'preferences_update' });
    return summary;
  }

  @Patch('me/avatar')
  setAvatar(
    @Req() req: AuthRequest,
    @Body() dto: SetAvatarDto,
  ): Promise<AccountSummary> {
    return this.accountsService.setAvatar(req.accountId, dto.mediaId);
  }

  @Delete('me/avatar')
  @HttpCode(200)
  deleteAvatar(@Req() req: AuthRequest): Promise<AccountSummary> {
    return this.accountsService.deleteAvatar(req.accountId);
  }

  // DR-10 BE-9: existing-account birthdate prompt (any authenticated user, own-only via session).
  @Patch('me/birthdate')
  setBirthdate(
    @Req() req: AuthRequest,
    @Body() dto: UpdateBirthdateDto,
  ): Promise<AccountSummary> {
    return this.accountsService.setBirthdate(req.accountId, dto.birthdate);
  }

  // 18+ settings panel prefill: owner-only read of the caller's OWN birthdate (own-only via
  // session, never a path param — not a PII leak, see accounts.service.getBirthdate).
  @Get('me/birthdate')
  getBirthdate(@Req() req: AuthRequest): Promise<BirthdateResponse> {
    return this.accountsService.getBirthdate(req.accountId);
  }
}

/** AD-1: the admin console's user management. Admin only (maintainers never manage roles). */
@Controller('admin/users')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin')
export class AdminUsersController {
  constructor(
    private readonly accountsService: AccountsService,
    private readonly bans: BansService,
  ) {}

  @Get()
  list(@Query() q: ListUsersQueryDto): Promise<AdminUsersResponse> {
    return this.accountsService.listUsers({ ...q, page: q.page ? Number(q.page) : undefined });
  }

  @Patch(':id/role')
  changeRole(@Req() req: AuthRequest, @Param('id') id: string, @Body() dto: UpdateRoleDto): Promise<AccountSummary> {
    return this.accountsService.updateRole(id, dto.role, req.accountId, dto.reason);
  }

  // AD-6: admin only (the class-level @Roles); the actor is the session, never a body field.
  @Post(':id/ban')
  @HttpCode(204)
  ban(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: BanDto): Promise<void> {
    return this.bans.ban(req.accountId, id, dto);
  }

  @Post(':id/unban')
  @HttpCode(204)
  unban(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UnbanDto): Promise<void> {
    return this.bans.unban(req.accountId, id, dto);
  }
}
