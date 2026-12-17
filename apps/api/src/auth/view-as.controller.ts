import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { IsUUID } from 'class-validator';
import type { StartViewAsRequest } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from './guards/session.guard';
import { RolesGuard } from './guards/roles.guard';
import { Roles } from './decorators/roles.decorator';
import { ViewAsService } from './view-as.service';
import { clientOf } from '../action-log/action-log.service';

class StartViewAsDto implements StartViewAsRequest {
  @IsUUID()
  accountId!: string;
}

/** Task 25 « Voir en tant que ». Starting is admin only; in the mode the session resolves as the target, so a
 *  second start is a write (403 « Lecture seule ») and nesting is impossible. */
@Controller('admin/view-as')
export class ViewAsController {
  constructor(private readonly viewAs: ViewAsService) {}

  @Post()
  @UseGuards(SessionGuard, RolesGuard)
  @Roles('admin')
  @HttpCode(204)
  start(@Req() req: AuthRequest, @Body() dto: StartViewAsDto): Promise<void> {
    return this.viewAs.start(req.accountId, req.jti, dto.accountId, clientOf(req));
  }

  /** Session only: in the mode the request resolves as the (non-admin) target, and only this session's mode ends. */
  @Post('stop')
  @UseGuards(SessionGuard)
  @HttpCode(204)
  stop(@Req() req: AuthRequest): Promise<void> {
    return this.viewAs.stop(req.jti, 'stop', clientOf(req));
  }
}
