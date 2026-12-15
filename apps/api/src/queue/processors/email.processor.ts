import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { Job } from 'bullmq';
import type { JobProcessor } from '../job-processor';
import type { EmailJob } from '@encre-et-plume/shared';
import { EMAIL_DAILY_CAP, EMAIL_TEMPLATES } from '@encre-et-plume/shared';
import { randomUUID } from 'node:crypto';
import { EMAIL_TRANSPORT } from '../../email/email-transport';
import type { EmailTransport } from '../../email/email-transport';
import { createEmailTransport } from '../../email/email-transport';
import { renderEmail } from '../../email/templates/render';
import { MetricsService } from '../../observability/metrics.service';
import { NotificationPreferencesService } from '../../preferences/preferences.service';
import { webOrigin } from '../../payments/payment-provider';
import { RedisService } from '../../redis/redis.service';
import { apiOrigin } from '../../email/origins';
import { foldIntoDigest } from '../../notifications/activity-digest';

// Re-export individual renderers so existing specs that import them from here still work.
export {
  renderVerificationEmail,
  renderPasswordResetEmail,
  renderPasswordChangedEmail,
} from '../../email/templates/render';

const EMAIL_FROM = process.env['EMAIL_FROM'] ?? 'Encre & Plume <no-reply@encre-et-plume.local>';

/** F-16 send ledger: a sent key is remembered as long as anything may re-queue it (job retries, re-drives, the weekly digest). */
const SEND_LEDGER_TTL_S = 7 * 24 * 3600;
/**
 * A claim taken before sending lives this long until the send is confirmed: a worker that crashes in between leaves it
 * to lapse, and the job's retries (EMAIL_RETRY, far longer) then send. Longer than any healthy SMTP exchange.
 */
export const PENDING_CLAIM_TTL_S = 10 * 60;
const SENT = 'sent';
/** The « sent » mark is written strictly, retried this many times (100 ms, then 200 ms between tries). */
export const SENT_MARK_TRIES = 3;
const SENT_MARK_BACKOFF_MS = 100;
const CAP_TTL_S = 2 * 24 * 3600;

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
  /**
   * F-16 stalls: the lock is renewed every 30 s while the worker lives, so only a crashed (or frozen) worker's job
   * stalls, seen about a minute later; it is put back up to 3 times (BullMQ's default is once) without spending an
   * attempt, and its pending send claim (10 minutes) makes that run wait for its retries rather than send twice.
   */
  readonly workerOptions = { lockDuration: 60_000, maxStalledCount: 3 };

  // ponytail: public so test can inject a spy logger without private field access hacks
  logger = new Logger(EmailProcessor.name);

  private readonly transport: EmailTransport;

  constructor(
    @Optional() @Inject(EMAIL_TRANSPORT) transport?: EmailTransport,
    @Optional() private readonly metrics?: MetricsService,
    // Optional only because older specs build the processor without it: an opt-out e-mail then fails loudly.
    @Optional() private readonly preferences?: NotificationPreferencesService,
    // F-16: the send ledger and the daily cap. Optional for the older specs (no ledger, no cap there).
    @Optional() private readonly redis?: RedisService,
  ) {
    // Fall back to env-selected transport when DI doesn't provide one (unit tests)
    this.transport = transport ?? createEmailTransport();
  }

  async process(data: EmailJob, _job: Job): Promise<void> {
    const entry = EMAIL_TEMPLATES[data.template];
    let to = data.to;
    let params = data.params;
    const headers: Record<string, string> = {};

    // F-16: an e-mail addressed to an account goes to that account AS IT IS NOW (address, erasure, ban) and, for an
    // opt-out one, only while the person still takes that category (F-15 at DISPATCH time), with its unsubscribe link:
    // in the footer (the /desabonnement page) and as RFC 8058 one-click headers (the API endpoint). An opt-out e-mail
    // that names no account is never sent: it could neither be checked nor unsubscribed from.
    if (entry && (data.accountId || !entry.mandatory)) {
      if (!this.preferences) throw new Error(`email ${data.template}: the preferences are not wired into EmailProcessor`);
      const recipient = data.accountId ? await this.preferences.recipient(data.accountId, entry.mandatory ? undefined : entry.pref) : null;
      if (!recipient) {
        this.logger.log(`email skipped (no recipient or opted out) template=${data.template}`);
        return;
      }
      to = recipient.email;
      if (recipient.unsubscribeToken) {
        const token = encodeURIComponent(recipient.unsubscribeToken);
        params = { ...params, unsubscribeUrl: `${webOrigin()}/desabonnement?token=${token}` };
        headers['List-Unsubscribe'] = `<${apiOrigin()}/unsubscribe/one-click?token=${token}>`;
        headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
      }
    }

    // F-16 send ledger. Completed jobs are removed, so a re-run fan-out or digest page re-adds the same key as a NEW
    // job: the ledger is what stops the second send. Claimed PENDING before sending (SET NX, PENDING_CLAIM_TTL_S),
    // marked « sent » for 7 days only once the send succeeded. Already sent: skip. Pending: another attempt is sending,
    // or crashed mid-send; fail retryably (no send, no loss) and let the claim lapse. Redis unreachable: send anyway (a
    // duplicate beats a lost e-mail, like the worker's own guard).
    const ledger = data.idempotencyKey && this.redis ? `email-sent:${data.idempotencyKey}` : null;
    const claim = `pending:${randomUUID()}`;
    if (ledger && (await this.redis!.setNxOrThrow(ledger, claim, PENDING_CLAIM_TTL_S).catch(() => null)) === false) {
      if ((await this.redis!.getOrThrow(ledger).catch(() => null)) === SENT) {
        this.logger.log(`email skipped (already sent) template=${data.template}`);
        return;
      }
      throw new Error(`email ${data.template}: a send of this key is in progress (or crashed); retrying once its claim lapses`);
    }
    const delivered = async () => {
      if (ledger) await this.markSent(ledger);
    };

    // F-16 flood cap: past EMAIL_DAILY_CAP opt-out e-mails today, this one folds into the person's next digest (and
    // counts as delivered in the ledger, so a retry never folds it twice). A fold Redis could not write is no fold:
    // the e-mail is sent rather than dropped.
    // ponytail: a failed send keeps its count (the cap errs on the quiet side).
    if (entry && !entry.mandatory && data.template !== 'activity_digest' && this.redis && data.accountId) {
      const key = `email-cap:${data.accountId}:${new Date().toISOString().slice(0, 10)}`;
      const sentToday = await this.redis.incr(key); // fail-open: 0
      if (sentToday === 1) await this.redis.expire(key, CAP_TTL_S);
      if (sentToday > EMAIL_DAILY_CAP && (await foldIntoDigest(this.redis, data.accountId, data.template))) {
        await delivered();
        this.logger.log(`email folded into the digest (daily cap) template=${data.template}`);
        return;
      }
    }

    const { subject, html, text } = renderEmail(data.template, params);

    // Only the send itself is in the try: whatever fails after a delivered e-mail must never release the claim or fail
    // the job, since either would send it again.
    try {
      await this.transport.send({
        to,
        from: EMAIL_FROM,
        subject,
        html,
        text,
        headers: Object.keys(headers).length ? headers : undefined,
      });
    } catch (err: unknown) {
      // The send failed: release OUR claim so the retry may send (a claim we no longer hold is left alone).
      if (ledger) await this.redis!.delIfEquals(ledger, claim);
      this.metrics?.incEmailFailed(data.template);
      throw err;
    }
    await delivered();
    try {
      // RGPD (F-9): the template only, never the address, the subject (a name, a title), a URL or a token.
      this.logger.log(`email sent template=${data.template}`);
      this.metrics?.incEmailSent(data.template);
    } catch (e) {
      this.logger.error(`email sent, metrics failed template=${data.template}: ${(e as Error).message}`);
    }
  }

  /**
   * The 7-day « sent » mark, written strictly (a fail-open write would lose it silently) with a few short in-job
   * retries. Still failing: one error log (the key: ids only) and the job completes. Never thrown: the e-mail is
   * already out, and a failed job would release nothing but retry into a second send once the pending claim lapses.
   */
  private async markSent(ledger: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.redis!.setOrThrow(ledger, SENT, SEND_LEDGER_TTL_S);
        return;
      } catch (e) {
        if (attempt >= SENT_MARK_TRIES) {
          this.logger.error(`email sent but its ledger mark failed key=${ledger}: ${(e as Error).message}`);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, SENT_MARK_BACKOFF_MS * attempt));
      }
    }
  }
}
