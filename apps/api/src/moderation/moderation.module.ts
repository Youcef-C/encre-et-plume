import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from '../auth/jwt-secret';
import { SessionGuard } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { NotificationsModule } from '../notifications/notifications.module';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { ContentModerationController } from './content-moderation.controller';
import { ContentModerationService } from './content-moderation.service';

/** AD-4: /admin/content (revoke, restore, listing). Exports the service so a report decision (AD-2) shares its side effects. */
@Module({
  imports: [JwtModule.register({ secret: getJwtSecret(), signOptions: { expiresIn: '7d' } }), NotificationsModule],
  controllers: [ContentModerationController],
  providers: [ContentModerationService, PrismaService, RedisService, SessionGuard, RolesGuard],
  exports: [ContentModerationService],
})
export class ModerationModule {}
