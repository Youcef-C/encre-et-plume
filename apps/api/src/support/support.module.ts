import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from '../auth/jwt-secret';
import { EmailModule } from '../email/email.module';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { OptionalSessionGuard } from '../auth/guards/optional-session.guard';
import { SupportController } from './support.controller';
import { RolesGuard } from '../auth/guards/roles.guard';
import { SessionGuard } from '../auth/guards/session.guard';
import { SupportAdminController } from './support-admin.controller';
import { SupportAdminService } from './support-admin.service';
import { SupportService } from './support.service';

/** F-21 support & contact: public POST /support/tickets (visitors + members); AD-14 staff triage under /admin/support/tickets. */
@Module({
  imports: [
    EmailModule,
    JwtModule.register({
      secret: getJwtSecret(),
      signOptions: { expiresIn: '7d' },
    }),
  ],
  controllers: [SupportController, SupportAdminController],
  providers: [SupportService, SupportAdminService, PrismaService, RedisService, OptionalSessionGuard, SessionGuard, RolesGuard],
  exports: [SupportAdminService],
})
export class SupportModule {}
