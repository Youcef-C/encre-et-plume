import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from '../auth/jwt-secret';
import { ContestsController } from './contests.controller';
import { ContestsService } from './contests.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { SessionGuard } from '../auth/guards/session.guard';
import { OptionalSessionGuard } from '../auth/guards/optional-session.guard';
import { BlocksModule } from '../blocks/blocks.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AgeGateService } from '../age-gate/age-gate.service';

/** PUB-7 contest participation. PE-6 (creation) and AD-9 (judging) extend it. */
@Module({
  imports: [JwtModule.register({ secret: getJwtSecret(), signOptions: { expiresIn: '7d' } }), BlocksModule, NotificationsModule],
  controllers: [ContestsController],
  providers: [ContestsService, PrismaService, RedisService, SessionGuard, OptionalSessionGuard, AgeGateService],
})
export class ContestsModule {}
