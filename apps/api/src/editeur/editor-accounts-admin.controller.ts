import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { AdminBulkResult, AdminEditorAccountCounts, AdminEditorAccountItem, AdminListResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RedisService } from '../redis/redis.service';
import { ActionLogService } from '../action-log/action-log.service';
import { exportFilters, parseAdminListQuery } from '../admin-list/admin-list';
import { runAdminExport } from '../admin-list/csv-export';
import { EDITOR_ACCOUNTS_LIST_SPEC, EditorAccountsAdminService } from './editor-accounts-admin.service';
import { AddEditorAccountDto, BulkEditorDecisionDto, EditorDecisionDto } from './dto/editor-account-admin.dto';

/** AD-3: admin only (role re-read from the DB by RolesGuard). `:id` is the verification REQUEST id. */
@Controller('admin/editor-accounts')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin')
export class EditorAccountsAdminController {
  constructor(
    private readonly service: EditorAccountsAdminService,
    private readonly redis: RedisService,
    private readonly actionLog: ActionLogService,
  ) {}

  @Get()
  list(@Query() raw: Record<string, unknown>): Promise<AdminListResponse<AdminEditorAccountItem>> {
    return this.service.list(parseAdminListQuery(raw, EDITOR_ACCOUNTS_LIST_SPEC));
  }

  // Static paths before ':id'.
  @Get('counts')
  counts(): Promise<AdminEditorAccountCounts> {
    return this.service.counts();
  }

  @Get('export')
  async export(@Req() req: AuthRequest, @Res() res: Response, @Query() raw: Record<string, unknown>): Promise<void> {
    const q = parseAdminListQuery(raw, EDITOR_ACCOUNTS_LIST_SPEC);
    await runAdminExport({ redis: this.redis, actionLog: this.actionLog }, req, res, {
      list: 'editor_accounts',
      filename: 'comptes-editeurs',
      filters: exportFilters(q),
      total: await this.service.count(q),
      header: ['Demande du', 'Maison', 'Nom', 'Courriel', 'Site', 'Statut', 'Décidé le', 'Décidé par', 'Motif'],
      fetchChunk: (skip, take) => this.service.exportRows(q, skip, take),
    });
  }

  /** Task 26 « Ajouter un compte »: an existing member (or unverified editor) becomes a verified publisher. */
  @Post()
  add(@Req() req: AuthRequest, @Body() dto: AddEditorAccountDto): Promise<AdminEditorAccountItem> {
    return this.service.add(req.accountId, dto);
  }

  @Post('bulk')
  bulk(@Req() req: AuthRequest, @Body() dto: BulkEditorDecisionDto): Promise<AdminBulkResult> {
    return this.service.bulk(req.accountId, dto.decision, dto.reason, dto.ids);
  }

  @Patch(':id')
  decide(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: EditorDecisionDto): Promise<AdminEditorAccountItem> {
    return this.service.decide(id, req.accountId, dto);
  }
}
