import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from '../auth/jwt-secret';
import { ReleasesController } from './releases.controller';
import { ReleasesService } from './releases.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { SessionGuard } from '../auth/guards/session.guard';
import { OptionalSessionGuard } from '../auth/guards/optional-session.guard';
import { BlocksModule } from '../blocks/blocks.module';

/** DR-15 release calendar. */
@Module({
  imports: [JwtModule.register({ secret: getJwtSecret(), signOptions: { expiresIn: '7d' } }), BlocksModule],
  controllers: [ReleasesController],
  providers: [ReleasesService, PrismaService, RedisService, SessionGuard, OptionalSessionGuard],
})
export class ReleasesModule {}
