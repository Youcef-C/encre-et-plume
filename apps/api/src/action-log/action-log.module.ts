import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from '../auth/jwt-secret';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { SessionGuard } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ActionLogController } from './action-log.controller';
import { ActionLogService } from './action-log.service';

/** AD-10. Global like the queue: any module's controller can inject ActionLogService.record() (cf. NotificationsService.create()). */
@Global()
@Module({
  imports: [JwtModule.register({ secret: getJwtSecret(), signOptions: { expiresIn: '7d' } })],
  controllers: [ActionLogController],
  providers: [ActionLogService, PrismaService, RedisService, SessionGuard, RolesGuard],
  exports: [ActionLogService],
})
export class ActionLogModule {}
