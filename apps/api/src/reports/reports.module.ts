import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from '../auth/jwt-secret';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { SessionGuard } from '../auth/guards/session.guard';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

/** PUB-6: POST /reports. AD-2 adds the staff queue on the same model. */
@Module({
  imports: [JwtModule.register({ secret: getJwtSecret(), signOptions: { expiresIn: '7d' } })],
  controllers: [ReportsController],
  providers: [ReportsService, PrismaService, RedisService, SessionGuard],
  exports: [ReportsService],
})
export class ReportsModule {}
