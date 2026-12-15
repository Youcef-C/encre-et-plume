import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { Job } from 'bullmq';
import type { JobProcessor } from '../job-processor';
import type { EmailJob } from '@encre-et-plume/shared';
import { EMAIL_TEMPLATES } from '@encre-et-plume/shared';
import { EMAIL_TRANSPORT } from '../../email/email-transport';
import type { EmailTransport } from '../../email/email-transport';
import { createEmailTransport } from '../../email/email-transport';
import { renderEmail } from '../../email/templates/render';
import { MetricsService } from '../../observability/metrics.service';
import { NotificationPreferencesService } from '../../preferences/preferences.service';
import { webOrigin } from '../../payments/payment-provider';

// Re-export individual renderers so existing specs that import them from here still work.
export {
  renderVerificationEmail,
  renderPasswordResetEmail,
  renderPasswordChangedEmail,
} from '../../email/templates/render';

const EMAIL_FROM = process.env['EMAIL_FROM'] ?? 'Encre & Plume <no-reply@encre-et-plume.local>';

/** The API's public origin, for the one-click unsubscribe URL (the same variable the web calls the API with). */
const apiOrigin = () => (process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001').replace(/\/+$/, '');

/**
 * Processor for the `email` queue (F-16).
 * Renders template → calls the injected transport (SMTP or log).
 * ponytail: @Optional() on transport + metrics so unit tests using `new EmailProcessor()`
 * still construct; falls back to env-selected transport (LogTransport in CI/test).
 */
@Injectable()
export class EmailProcessor implements JobProcessor<EmailJob> {
  readonly queue = 'email' as const;
  readonly concurrency = 5;

  // ponytail: public so test can inject a spy logger without private field access hacks
  logger = new Logger(EmailProcessor.name);

  private readonly transport: EmailTransport;

  constructor(
    @Optional() @Inject(EMAIL_TRANSPORT) transport?: EmailTransport,
    @Optional() private readonly metrics?: MetricsService,
    // Optional only because older specs build the processor without it: an opt-out e-mail then fails loudly.
    @Optional() private readonly preferences?: NotificationPreferencesService,
  ) {
    // Fall back to env-selected transport when DI doesn't provide one (unit tests)
    this.transport = transport ?? createEmailTransport();
  }

  async process(data: EmailJob, _job: Job): Promise<void> {
    const entry = EMAIL_TEMPLATES[data.template];
    let params = data.params;
    const headers: Record<string, string> = {};

    // F-15 at DISPATCH time (an opt-out made after the enqueue still wins), then the unsubscribe link of that
    // category: in the footer (the /desabonnement page) and as RFC 8058 one-click headers (the API endpoint).
    if (entry && !entry.mandatory) {
      if (!this.preferences) throw new Error(`email ${data.template}: the preferences are not wired into EmailProcessor`);
      const recipient = await this.preferences.emailRecipient(data.to, entry.pref);
      if (!recipient) {
        this.logger.log(`email skipped (opted out) template=${data.template}`);
        return;
      }
      const token = encodeURIComponent(this.preferences.buildUnsubscribeToken(recipient.accountId, entry.pref));
      params = { ...params, unsubscribeUrl: `${webOrigin()}/desabonnement?token=${token}` };
      headers['List-Unsubscribe'] = `<${apiOrigin()}/unsubscribe/one-click?token=${token}>`;
      headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
    }

    const { subject, html, text } = renderEmail(data.template, params);

    try {
      await this.transport.send({
        to: data.to,
        from: EMAIL_FROM,
        subject,
        html,
        text,
        headers: Object.keys(headers).length ? headers : undefined,
      });
      // RGPD (F-9): the template only, never the address, the subject (a name, a title), a URL or a token.
      this.logger.log(`email sent template=${data.template}`);
      this.metrics?.incEmailSent(data.template);
    } catch (err: unknown) {
      this.metrics?.incEmailFailed(data.template);
      throw err;
    }
  }
}
