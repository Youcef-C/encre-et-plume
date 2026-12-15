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
import { ProfileReviewsController, ReviewModerationController, ReviewsController } from './reviews.controller';
import { ReviewsService } from './reviews.service';

/** PUB-3: /works/:workId/reviews (list, upsert). AD-5 adds moderation on the same model. */
@Module({
  imports: [JwtModule.register({ secret: getJwtSecret(), signOptions: { expiresIn: '7d' } }), BlocksModule, NotificationsModule],
  controllers: [ReviewsController, ReviewModerationController, ProfileReviewsController],
  providers: [ReviewsService, AgeGateService, PrismaService, RedisService, SessionGuard, OptionalSessionGuard],
})
export class ReviewsModule {}
