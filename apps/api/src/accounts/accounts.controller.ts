import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ADMIN_USER_STATUS_LABEL, type AccountSearchResponse, type AccountSummary, type AdminBulkResult, type AdminUserDetail, type AdminUsersResponse, type BirthdateResponse, type UserRole } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { AccountsService, USERS_LIST_SPEC } from './accounts.service';
import { BansService } from './bans.service';
import { BanDto, UnbanDto } from './dto/ban.dto';
import { BulkUsersDto } from './dto/bulk-users.dto';
import { AdminUsersBulkService } from './admin-users-bulk.service';
import { EmailVerificationService } from '../auth/email-verification.service';
import { UpdateRoleDto } from './dto/update-role.dto';
import { UpdatePreferencesDto } from './dto/update-preferences.dto';
import { SetAvatarDto } from './dto/set-avatar.dto';
import { UpdateBirthdateDto } from './dto/update-birthdate.dto';
import { ActionLogService } from '../action-log/action-log.service';
import { RedisService } from '../redis/redis.service';
import { parseAdminListQuery } from '../admin-list/admin-list';
import { runAdminExport } from '../admin-list/csv-export';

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

const ROLE_FR: Record<UserRole, string> = { utilisateur: 'Membre', maintainer: 'Modération', editor: 'Édition', admin: 'Admin' };
export const USERS_EXPORT_HEADER = ['Nom', 'E-mail', 'Rôle', 'Statut', 'E-mail vérifié', 'Maison vérifiée', 'Inscription', 'Œuvres publiées', 'Signalements reçus', 'Profil'];

/** AD-1: the admin console's user management. Admin only (maintainers never manage roles). */
@Controller('admin/users')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin')
export class AdminUsersController {
  constructor(
    private readonly accountsService: AccountsService,
    private readonly bans: BansService,
    private readonly redis: RedisService,
    private readonly actionLog: ActionLogService,
    private readonly bulkUsers: AdminUsersBulkService,
    private readonly verification: EmailVerificationService,
  ) {}

  @Get()
  list(@Query() raw: Record<string, unknown>): Promise<AdminUsersResponse> {
    return this.accountsService.listUsers(parseAdminListQuery(raw, USERS_LIST_SPEC));
  }

  // Declared before the `:id` routes. Streams the whole filtered list (or the `ids` selection) as CSV, audited.
  @Get('export')
  async export(@Req() req: AuthRequest, @Res() res: Response, @Query() raw: Record<string, unknown>): Promise<void> {
    const q = parseAdminListQuery(raw, USERS_LIST_SPEC);
    const total = await this.accountsService.countUsers(q);
    await runAdminExport({ redis: this.redis, actionLog: this.actionLog }, req, res, {
      list: 'users',
      filename: 'utilisateurs',
      filters: { q: q.q, ...q.filters, ids: q.ids?.length },
      total,
      header: USERS_EXPORT_HEADER,
      fetchChunk: async (skip, take) =>
        (await this.accountsService.usersRange(q, skip, take)).map((u) => [
          u.displayName, u.email, ROLE_FR[u.role], ADMIN_USER_STATUS_LABEL[u.status], u.emailVerified, u.publisherVerified,
          new Date(u.createdAt), u.worksPublished, u.reportsOpen, `/${u.slug}`,
        ]),
    });
  }

  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string): Promise<AdminUserDetail> {
    return this.accountsService.userDetail(id);
  }

  // AD-6: at most 100 accounts, one shared reason; admins and the actor are skipped and reported.
  @Post('bulk')
  @HttpCode(200)
  bulk(@Req() req: AuthRequest, @Body() dto: BulkUsersDto): Promise<AdminBulkResult> {
    return this.bulkUsers.run(req.accountId, dto);
  }

  @Post(':id/verification-email')
  @HttpCode(204)
  resendVerification(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.verification.resendForAccount(id);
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
