import { Body, Controller, Get, Param, Patch, Query, Req, UseGuards } from '@nestjs/common';
import type { AdminContentResponse, ContentStatusResponse } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { ContentModerationService } from './content-moderation.service';
import { ContentParamsDto, ContentStatusDto, ListContentQueryDto } from './dto/content-moderation.dto';

/** AD-4: editorial staff only (maintainer + admin); the guard re-reads the role from the DB. */
@Controller('admin/content')
@UseGuards(SessionGuard, RolesGuard)
@Roles('admin', 'maintainer')
export class ContentModerationController {
  constructor(private readonly service: ContentModerationService) {}

  @Get()
  list(@Query() q: ListContentQueryDto): Promise<AdminContentResponse> {
    return this.service.list(q.type, q.visibility, q.page);
  }

  @Patch(':type/:id/status')
  setStatus(@Req() req: AuthRequest, @Param() p: ContentParamsDto, @Body() dto: ContentStatusDto): Promise<ContentStatusResponse> {
    return this.service.setStatus(req.accountId, p.type, p.id, dto);
  }
}
