import { Module, type OnModuleInit } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from '../auth/jwt-secret';
import { AccountsController, AdminUsersController } from './accounts.controller';
import { AccountsService } from './accounts.service';
import { BansService } from './bans.service';
import { SanctionsService } from './sanctions.service';
import { AppealsLinkController, MySanctionsController, SanctionsAdminController } from './sanctions.controller';
import { EmailModule } from '../email/email.module';
import { ModerationModule } from '../moderation/moderation.module';
import { MessagingModule } from '../messaging/messaging.module';
import { SessionGuard } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { MediaModule } from '../media/media.module';
import { ConnectionsModule } from '../connections/connections.module';
import { BlocksModule } from '../blocks/blocks.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { emailDenylistSecret } from './email-denylist';
import { AdminUsersBulkService } from './admin-users-bulk.service';
import { EmailVerificationService } from '../auth/email-verification.service';

@Module({
  imports: [
    MediaModule, // exports MediaService → AccountsService.setAvatar
    ConnectionsModule, // MC-13: connectedIds for reachable-user search
    EmailModule, // AD-6: ban notice
    ModerationModule, // AD-6: cache invalidation of hidden content
    MessagingModule, // AD-6: disconnect the sockets of a banned person
    NotificationsModule, // AD-13: the in-app notice of a sanction or a decision
    BlocksModule, // MC-13: blockedPairIds for reachable-user search
    JwtModule.register({
      secret: getJwtSecret(),
      signOptions: { expiresIn: '7d' },
    }),
  ],
  controllers: [AccountsController, AdminUsersController, SanctionsAdminController, MySanctionsController, AppealsLinkController],
  providers: [AccountsService, BansService, SanctionsService, AdminUsersBulkService, EmailVerificationService, SessionGuard, RolesGuard, PrismaService, RedisService], // EmailVerificationService: AD-6 resend (stateless, re-provided like PrismaService)
  exports: [BansService, SanctionsService], // AD-2: the report « Bannir / Avertir / Suspendre » actions
})
export class AccountsModule implements OnModuleInit {
  /** Owner 2026-12-15: the banned e-mails' hash key. The API and the worker (the erasure) both load this module, so both refuse to boot without it in production. */
  onModuleInit(): void {
    emailDenylistSecret();
  }
}
