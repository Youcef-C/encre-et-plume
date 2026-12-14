import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import type { EditorAccessDto, EditorVerificationRequestDto } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { EditeurService } from './editeur.service';
import { VerificationRequestDto } from './dto/verification-request.dto';

/** PE-1. The class default is verified editors only (RolesGuard: role editor AND verified, from the DB),
 *  so a new route here is gated unless it opts out. Only the two routes an UNVERIFIED editor must reach
 *  to ask for verification opt out, with an empty `@Roles()`; the service re-checks role from the DB. */
@Controller('editeur')
@UseGuards(SessionGuard, RolesGuard)
@Roles('editor')
export class EditeurController {
  constructor(private readonly service: EditeurService) {}

  @Get('access')
  @Roles() // session-only: an unverified editor reads its own status
  access(@Req() req: AuthRequest): Promise<EditorAccessDto> {
    return this.service.access(req.accountId);
  }

  @Post('verification-request')
  @Roles() // session-only: an unverified editor files the request
  request(@Req() req: AuthRequest, @Body() dto: VerificationRequestDto): Promise<EditorVerificationRequestDto> {
    return this.service.request(req.accountId, dto);
  }
}
