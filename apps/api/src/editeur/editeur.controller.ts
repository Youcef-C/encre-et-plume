import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import type { EditorAccessDto, EditorVerificationRequestDto } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { EditeurService } from './editeur.service';
import { VerificationRequestDto } from './dto/verification-request.dto';

/** PE-1. Session-only on purpose (not RolesGuard): an UNVERIFIED editor must reach these two to ask;
 *  the service re-checks role from the DB. The verified-only surfaces (PE-2+) use @Roles('editor'). */
@Controller('editeur')
@UseGuards(SessionGuard)
export class EditeurController {
  constructor(private readonly service: EditeurService) {}

  @Get('access')
  access(@Req() req: AuthRequest): Promise<EditorAccessDto> {
    return this.service.access(req.accountId);
  }

  @Post('verification-request')
  request(@Req() req: AuthRequest, @Body() dto: VerificationRequestDto): Promise<EditorVerificationRequestDto> {
    return this.service.request(req.accountId, dto);
  }
}
