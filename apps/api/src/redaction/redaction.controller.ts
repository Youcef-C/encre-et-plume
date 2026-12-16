import { Controller, Get, UseGuards } from '@nestjs/common';
import type { RedactionOverview } from '@encre-et-plume/shared';
import { SessionGuard } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RedactionService } from './redaction.service';

/** PE-7: the moderation desk, `maintainer` (and admin, who passes every role gate); 403 for every other role, the guard re-reads the role from the DB. */
@Controller('redaction')
@UseGuards(SessionGuard, RolesGuard)
@Roles('maintainer')
export class RedactionController {
  constructor(private readonly service: RedactionService) {}

  @Get('overview')
  overview(): Promise<RedactionOverview> {
    return this.service.overview();
  }
}
