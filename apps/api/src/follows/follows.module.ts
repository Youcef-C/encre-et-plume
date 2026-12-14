import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from '../auth/jwt-secret';
import { FollowsController } from './follows.controller';
import { FollowsService } from './follows.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { SessionGuard } from '../auth/guards/session.guard';
import { OptionalSessionGuard } from '../auth/guards/optional-session.guard';
import { BlocksModule } from '../blocks/blocks.module';

/** PUB-4 follow graph. Exports FollowsService for the publish-notification audience (followerIds). */
@Module({
  imports: [JwtModule.register({ secret: getJwtSecret(), signOptions: { expiresIn: '7d' } }), BlocksModule],
  controllers: [FollowsController],
  providers: [FollowsService, PrismaService, RedisService, SessionGuard, OptionalSessionGuard],
  exports: [FollowsService],
})
export class FollowsModule {}
