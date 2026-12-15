import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Query, Req, UseGuards } from '@nestjs/common';
import type { AdminEditorAccountCounts, AdminEditorAccountItem, AdminEditorAccountsResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { EditorAccountsAdminService } from './editor-accounts-admin.service';
import { EditorDecisionDto, ListEditorAccountsQueryDto } from './dto/editor-account-admin.dto';

/** AD-3: admin only (role re-read from the DB by RolesGuard). `:id` is the verification REQUEST id. */
@Controller('admin/editor-accounts')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin')
export class EditorAccountsAdminController {
  constructor(private readonly service: EditorAccountsAdminService) {}

  @Get()
  list(@Query() q: ListEditorAccountsQueryDto): Promise<AdminEditorAccountsResponse> {
    // ValidationPipe has no `transform`: defaults and @Type do not apply, coerce here.
    return this.service.list(q.status ?? 'pending', Math.max(1, Math.floor(Number(q.page)) || 1));
  }

  // Static path before ':id'.
  @Get('counts')
  counts(): Promise<AdminEditorAccountCounts> {
    return this.service.counts();
  }

  @Patch(':id')
  decide(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: EditorDecisionDto): Promise<AdminEditorAccountItem> {
    return this.service.decide(id, req.accountId, dto);
  }
}
