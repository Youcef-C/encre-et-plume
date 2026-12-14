import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from '../auth/jwt-secret';
import { OptionalSessionGuard } from '../auth/guards/optional-session.guard';
import { SessionGuard } from '../auth/guards/session.guard';
import { AgeGateService } from '../age-gate/age-gate.service';
import { BlocksModule } from '../blocks/blocks.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { CommentsController } from './comments.controller';
import { CommentsService } from './comments.service';

/** PUB-2: /comments (thread read, post, heart). AD-5 adds moderation on the same model. */
@Module({
  imports: [JwtModule.register({ secret: getJwtSecret(), signOptions: { expiresIn: '7d' } }), BlocksModule, NotificationsModule],
  controllers: [CommentsController],
  providers: [CommentsService, AgeGateService, PrismaService, RedisService, SessionGuard, OptionalSessionGuard],
})
export class CommentsModule {}
