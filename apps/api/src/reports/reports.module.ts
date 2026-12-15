import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from '../auth/jwt-secret';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { SessionGuard } from '../auth/guards/session.guard';
import { ReportsController } from './reports.controller';
import { ReportsAdminController } from './reports-admin.controller';
import { ReportsAdminService } from './reports-admin.service';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AgeGateService } from '../age-gate/age-gate.service';
import { ReportsService } from './reports.service';
import { ModerationModule } from '../moderation/moderation.module';
import { AccountsModule } from '../accounts/accounts.module';
import { EmailModule } from '../email/email.module';

/** PUB-6: POST /reports. AD-2 adds the staff queue (/admin/reports) on the same model. */
@Module({
  imports: [JwtModule.register({ secret: getJwtSecret(), signOptions: { expiresIn: '7d' } }), ModerationModule, AccountsModule, EmailModule], // EmailModule: F-16 report decision to the reporter
  controllers: [ReportsController, ReportsAdminController],
  providers: [ReportsService, AgeGateService, ReportsAdminService, RolesGuard, PrismaService, RedisService, SessionGuard],
  exports: [ReportsService],
})
export class ReportsModule {}
