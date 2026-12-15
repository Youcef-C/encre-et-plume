import { Injectable } from '@nestjs/common';
import { EMAIL_TEMPLATES } from '@encre-et-plume/shared';
import type { EmailTemplateKey, EmailDataByTemplate, EnqueueOptions } from '@encre-et-plume/shared';
import { QueueService } from '../queue/queue.service';
import { NotificationPreferencesService } from '../preferences/preferences.service';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class EmailService {
  constructor(
    private readonly queueService: QueueService,
    private readonly preferences: NotificationPreferencesService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Validate → preference-check → enqueue on the `email` queue.
   * Rendering stays in EmailProcessor (keeps the job payload light — { to, template, params }).
   * F-15: mandatory templates always send; an opt-out one is skipped when the person turned its category off.
   * EmailProcessor checks again when it sends (an opt-out made in between still wins) and adds the unsubscribe link.
   */
  async send<K extends EmailTemplateKey>(
    template: K,
    to: string,
    data: EmailDataByTemplate[K],
    opts?: Pick<EnqueueOptions, 'idempotencyKey'>,
  ): Promise<void> {
    const entry = EMAIL_TEMPLATES[template];
    if (!entry) {
      throw new Error(`Unknown email template: "${template as string}"`);
    }

    if (!entry.mandatory && !(await this.preferences.emailRecipient(to, entry.pref))) {
      return;
    }

    await this.queueService.enqueue(
      'email',
      template,
      { to, template, params: data as unknown as Record<string, string> },
      opts?.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : undefined,
    );
  }

  /**
   * The same, addressed by account id (what every event knows): greets the person by their display name.
   * An erased account gets nothing; a banned one gets only the mandatory e-mails (money, moderation), never
   * an engagement one for a platform it cannot use.
   */
  async sendToAccount<K extends EmailTemplateKey>(
    template: K,
    accountId: string,
    data: Omit<EmailDataByTemplate[K], 'displayName'>,
    opts?: Pick<EnqueueOptions, 'idempotencyKey'>,
  ): Promise<void> {
    const mandatory = EMAIL_TEMPLATES[template]?.mandatory ?? true;
    const account = await this.prisma.account.findFirst({
      where: { id: accountId, deletedAt: null, ...(mandatory ? {} : { bannedAt: null }) },
      select: { email: true, displayName: true },
    });
    if (!account) return;
    await this.send(template, account.email, { ...data, displayName: account.displayName } as EmailDataByTemplate[K], opts);
  }
}
