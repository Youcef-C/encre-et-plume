import { Body, Controller, Get, HttpCode, Param, Put, Req, UseGuards } from '@nestjs/common';
import type { ReadingDirectionState } from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { ReadingProgressService } from './reading-progress.service';
import { ReadingDirectionDto, ReadingProgressDto } from './dto/reading-progress.dto';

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

  /** DR-4: « Sens de lecture » remembered per reader and per work (a visitor keeps it in the browser instead). */
  @Get(':workSlug/direction')
  getDirection(@Req() req: AuthRequest, @Param('workSlug') workSlug: string): Promise<ReadingDirectionState> {
    return this.service.getDirection(req.accountId, workSlug);
  }

  @Put(':workSlug/direction')
  @HttpCode(204)
  async setDirection(@Req() req: AuthRequest, @Param('workSlug') workSlug: string, @Body() dto: ReadingDirectionDto): Promise<void> {
    await this.service.setDirection(req.accountId, workSlug, dto.direction);
  }
}
