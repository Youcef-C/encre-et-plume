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
import { NotificationsModule } from '../notifications/notifications.module';
import { MessagingModule } from '../messaging/messaging.module';
import { EmailModule } from '../email/email.module';

/** PUB-6: POST /reports. AD-2 adds the staff queue (/admin/reports) on the same model. */
@Module({
  // NotificationsModule: AD-2 in-app notice to the reporter; MessagingModule: MC-10 message removal side effects;
  // EmailModule: F-16 report decision e-mail to the reporter.
  imports: [JwtModule.register({ secret: getJwtSecret(), signOptions: { expiresIn: '7d' } }), ModerationModule, AccountsModule, NotificationsModule, MessagingModule, EmailModule],
  controllers: [ReportsController, ReportsAdminController],
  providers: [ReportsService, AgeGateService, ReportsAdminService, RolesGuard, PrismaService, RedisService, SessionGuard],
  exports: [ReportsAdminService, ReportsService],
})
export class ReportsModule {}
