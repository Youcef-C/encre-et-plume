import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import type { ShareMeta } from '@encre-et-plume/shared';
import { ShareService } from './share.service';

/** PUB-5. Public (no guard): a shared link is viewable without an account. */
@Controller('share')
export class ShareController {
  constructor(private readonly service: ShareService) {}

  @Get(':targetType/:targetId')
  get(@Param('targetType') targetType: string, @Param('targetId', ParseUUIDPipe) targetId: string): Promise<ShareMeta> {
    return this.service.getShare(targetType, targetId);
  }
}
