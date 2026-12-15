import { Body, Controller, HttpCode, Param, Put, Req, UseGuards } from '@nestjs/common';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { ReadingProgressService } from './reading-progress.service';
import { ReadingProgressDto } from './dto/reading-progress.dto';

/** PUT /me/reading-progress — authenticated; strictly self via req.accountId (DR-4, B9/B11). */
@Controller('me/reading-progress')
@UseGuards(SessionGuard)
export class ReadingProgressController {
  constructor(private readonly service: ReadingProgressService) {}

  @Put()
  @HttpCode(204)
  async save(@Req() req: AuthRequest, @Body() dto: ReadingProgressDto): Promise<void> {
    await this.service.save(req.accountId, dto);
  }

  /** DR-3 « Marquer comme lu » (idempotent). */
  @Put(':workSlug/read')
  @HttpCode(204)
  async markRead(@Req() req: AuthRequest, @Param('workSlug') workSlug: string): Promise<void> {
    await this.service.markRead(req.accountId, workSlug);
  }
}
