import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from '../auth/jwt-secret';
import { QueueService } from './queue.service';
import { WorkerRunner } from './worker-runner';
import { JobMetrics } from './job-metrics';
import { NotificationsFanoutProcessor } from './processors/notifications-fanout.processor';
import { ImageProcessingProcessor } from './processors/image-processing.processor';
import { EmailProcessor } from './processors/email.processor';
import { DataExportProcessor } from './processors/data-export.processor';
import { AccountErasureProcessor } from './processors/account-erasure.processor';
import { CloseCallProcessor } from './processors/close-call.processor';
import { TrendingProcessor } from './processors/trending.processor';
import { MaintenanceProcessor } from './processors/maintenance.processor';
import { StripeEventsProcessor } from './processors/stripe-events.processor';
import { PayoutsProcessor } from './processors/payouts.processor';
import { ProjectJobsProcessor } from './processors/project-jobs.processor';
import { S3StorageService } from '../media/s3-storage.service';
import { QUEUE_PROCESSORS } from './job-processor';
import { QueueHealthController } from './queue-health.controller';
import { NotificationsModule } from '../notifications/notifications.module';
import { MediaModule } from '../media/media.module';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { SessionGuard } from '../auth/guards/session.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { EMAIL_TRANSPORT, createEmailTransport } from '../email/email-transport';
import { EmailService } from '../email/email.service';
import { PreferencesModule } from '../preferences/preferences.module';
import { FollowsService } from '../follows/follows.service';
import { BlocksService } from '../blocks/blocks.service';
import { PrivacyService } from '../privacy/privacy.service';
import { PAYMENT_PROVIDER, createPaymentProvider } from '../payments/payment-provider';
import { ProjectDeletionService } from '../projects/project-deletion.service';

@Global()
@Module({
  imports: [
    NotificationsModule, // exports NotificationsService → injected into NotificationsFanoutProcessor + DataExportProcessor
    MediaModule,         // exports MediaService → injected into ImageProcessingProcessor + DataExportProcessor + AccountErasureProcessor
    PreferencesModule,   // F-15: exports NotificationPreferencesService → EmailService's opt-out check (no circular dep: PreferencesModule imports nothing from here)
    JwtModule.register({
      secret: getJwtSecret(),
      signOptions: { expiresIn: '7d' },
    }),
  ],
  controllers: [QueueHealthController],
  providers: [
    QueueService,
    WorkerRunner,
    JobMetrics,
    NotificationsFanoutProcessor,
    ImageProcessingProcessor,
    EmailProcessor,
    DataExportProcessor,     // F-14
    AccountErasureProcessor, // F-14
    CloseCallProcessor,      // MC-4
    TrendingProcessor,       // DR-13
    MaintenanceProcessor,    // F-25
    StripeEventsProcessor,   // MR-1: payment events → the money write (one transaction, idempotent)
    PayoutsProcessor,        // MR-6: payouts (transfer under a Redis mutex, idempotent), the monthly run
    ProjectJobsProcessor,    // CS-9 5F exports (+ CS-12 duplicates): built off the request path
    S3StorageService,        // CS-9: the exports read and write bytes directly (stateless client)
    // F-16: EMAIL_TRANSPORT in QueueModule (not EmailModule) — avoids circular dep:
    // EmailService (in EmailModule) injects QueueService (in QueueModule @Global).
    { provide: EMAIL_TRANSPORT, useFactory: createEmailTransport },
    // F-14: EmailService provided directly (no EmailModule import) — avoids circular dep.
    // EmailService only injects QueueService which is global in this same module.
    EmailService,
    // F-25: PrivacyService provided directly (no PrivacyModule import) for MaintenanceProcessor's
    // data-exports sweep — importing PrivacyModule would be circular (it imports EmailModule, which
    // imports QueueModule). Same escape hatch as EmailService above; the service is stateless.
    PrivacyService,
    // PUB-1: the release announce reads the creators' followers + blocks; plain services, provided directly (same circularity escape hatch).
    FollowsService,
    BlocksService,
    // F-14: the erasure cancels the account's subscriptions at the provider (MR-4 seam); stateless.
    { provide: PAYMENT_PROVIDER, useFactory: () => createPaymentProvider() },
    // F-14: the erasure deletes sole-owned projects through CS-16 (Prisma + Notifications only; same escape hatch).
    ProjectDeletionService,
    {
      // ponytail: factory collects processors; add new processors by extending inject + factory args
      provide: QUEUE_PROCESSORS,
      useFactory: (
        fanout: NotificationsFanoutProcessor,
        imgProc: ImageProcessingProcessor,
        emailProc: EmailProcessor,
        dataExport: DataExportProcessor,
        accountErasure: AccountErasureProcessor,
        closeCall: CloseCallProcessor,
        trending: TrendingProcessor,
        maintenance: MaintenanceProcessor,
        stripeEvents: StripeEventsProcessor,
        payouts: PayoutsProcessor,
        projectJobs: ProjectJobsProcessor,
      ) => [fanout, imgProc, emailProc, dataExport, accountErasure, closeCall, trending, maintenance, stripeEvents, payouts, projectJobs],
      inject: [NotificationsFanoutProcessor, ImageProcessingProcessor, EmailProcessor, DataExportProcessor, AccountErasureProcessor, CloseCallProcessor, TrendingProcessor, MaintenanceProcessor, StripeEventsProcessor, PayoutsProcessor, ProjectJobsProcessor],
    },
    PrismaService,
    SessionGuard,
    RolesGuard,
    RedisService,
  ],
  exports: [QueueService],
})
export class QueueModule {}
