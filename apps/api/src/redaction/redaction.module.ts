import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from '../auth/jwt-secret';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { SessionGuard } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { RedactionController } from './redaction.controller';
import { RedactionService } from './redaction.service';

/** PE-7: the maintainer's editorial desk. */
@Module({
  imports: [JwtModule.register({ secret: getJwtSecret(), signOptions: { expiresIn: '7d' } })],
  controllers: [RedactionController],
  providers: [RedactionService, RolesGuard, SessionGuard, PrismaService, RedisService],
})
export class RedactionModule {}
