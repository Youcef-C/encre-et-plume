import { Injectable } from '@nestjs/common';
import { EMAIL_TEMPLATES } from '@encre-et-plume/shared';
import type { EmailTemplateKey, EmailDataByTemplate, EnqueueOptions } from '@encre-et-plume/shared';
import { QueueService } from '../queue/queue.service';
import { NotificationPreferencesService } from '../preferences/preferences.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * F-16: every e-mail job's retries. 8 attempts from 30 s, doubling (about an hour in all): far longer than the
 * processor's pending send claim (PENDING_CLAIM_TTL_S), so an attempt that crashed mid-send is retried once its claim
 * lapsed, and an SMTP outage is waited out.
 */
export const EMAIL_RETRY = { attempts: 8, backoffMs: 30_000 };

@Injectable()
export class EmailService {
  constructor(
    private readonly queueService: QueueService,
    private readonly preferences: NotificationPreferencesService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Validate → preference-check → enqueue on the `email` queue.
   * Rendering stays in EmailProcessor (keeps the job payload light — { to, accountId, template, params }).
   * F-15: mandatory templates always send; an opt-out one is skipped when the person turned its category off, and is
   * always addressed by account (`accountId`): EmailProcessor reads that account again when it sends (an opt-out or
   * an address change made in between still wins) and adds the unsubscribe link. The idempotency key rides in the
   * job too: it is the processor's send-ledger key.
   */
  async send<K extends EmailTemplateKey>(
    template: K,
    to: string,
    data: EmailDataByTemplate[K],
    opts?: Pick<EnqueueOptions, 'idempotencyKey'> & { accountId?: string },
  ): Promise<void> {
    const entry = EMAIL_TEMPLATES[template];
    if (!entry) {
      throw new Error(`Unknown email template: "${template as string}"`);
    }

    if (!entry.mandatory) {
      if (!opts?.accountId) throw new Error(`Opt-out e-mail "${template as string}" must be addressed by account (sendToAccount)`);
      if (!(await this.preferences.recipient(opts.accountId, entry.pref))) return;
    }

    await this.queueService.enqueue(
      'email',
      template,
      {
        to,
        template,
        params: data as unknown as Record<string, string>,
        ...(opts?.accountId && { accountId: opts.accountId }),
        ...(opts?.idempotencyKey && { idempotencyKey: opts.idempotencyKey }),
      },
      { ...EMAIL_RETRY, ...(opts?.idempotencyKey && { idempotencyKey: opts.idempotencyKey }) },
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
    await this.send(template, account.email, { ...data, displayName: account.displayName } as EmailDataByTemplate[K], { ...opts, accountId });
  }
}
