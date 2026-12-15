import { Module, type OnModuleInit } from '@nestjs/common';
import { assertMailOrigins } from './origins';
import { EmailService } from './email.service';
import { QueueModule } from '../queue/queue.module';
import { PreferencesModule } from '../preferences/preferences.module';
import { PrismaService } from '../prisma/prisma.service';

/**
 * F-16: Email module — provides EmailService (validate + preference-check + enqueue).
 * Imports QueueModule (EmailService enqueues) and PreferencesModule (F-15 opt-out check).
 * QueueModule does NOT import EmailModule → no cycle.
 * PreferencesModule depends only on PrismaService → no cycle.
 */
@Module({
  imports: [QueueModule, PreferencesModule],
  providers: [EmailService, PrismaService], // PrismaService: sendToAccount reads the address
  exports: [EmailService],
})
export class EmailModule implements OnModuleInit {
  /** F-16: the API and the worker both load this module, so both refuse to boot with localhost mail links in production. */
  onModuleInit(): void {
    assertMailOrigins();
  }
}
