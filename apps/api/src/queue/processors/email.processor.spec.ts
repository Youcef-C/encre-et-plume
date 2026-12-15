import type { Job } from 'bullmq';
import { EMAIL_RETRY } from '../../email/email.service';
import {
  PENDING_CLAIM_TTL_S,
  SENT_MARK_TRIES,
  EmailProcessor,
  renderVerificationEmail,
  renderPasswordResetEmail,
  renderPasswordChangedEmail,
} from './email.processor';
import type { EmailJob } from '@encre-et-plume/shared';
import type { EmailTransport } from '../../email/email-transport';
import type { MetricsService } from '../../observability/metrics.service';
import type { NotificationPreferencesService } from '../../preferences/preferences.service';
import { EMAIL_DAILY_CAP, EMAIL_TEMPLATES } from '@encre-et-plume/shared';
import type { EmailTemplateKey } from '@encre-et-plume/shared';

const VERIFY_JOB: EmailJob = {
  to: 'yuki@test.com',
  template: 'email_verification',
  params: {
    verifyUrl: 'http://localhost:3000/verifier-email?token=abc123',
    displayName: 'Yuki Moreau',
  },
};

describe('renderVerificationEmail', () => {
  it('returns a French subject containing the platform name', () => {
    const { subject } = renderVerificationEmail(VERIFY_JOB.params);
    expect(subject).toContain('Encre & Plume');
    expect(subject).toContain('Confirmez');
  });

  it('body contains verifyUrl', () => {
    const { text } = renderVerificationEmail(VERIFY_JOB.params);
    expect(text).toContain('http://localhost:3000/verifier-email?token=abc123');
  });

  it('body contains displayName', () => {
    const { text } = renderVerificationEmail(VERIFY_JOB.params);
    expect(text).toContain('Yuki Moreau');
  });
});

// ── EmailProcessor — no-token-logging (existing assertions, kept) ─────────────

describe('EmailProcessor — no-token-logging assertions', () => {
  let processor: EmailProcessor;
  let logger: { log: jest.Mock; warn: jest.Mock };
  let mockTransport: { send: jest.Mock };

  beforeEach(() => {
    logger = { log: jest.fn(), warn: jest.fn() };
    mockTransport = { send: jest.fn().mockResolvedValue(undefined) };
    processor = new EmailProcessor(mockTransport as unknown as EmailTransport);
    (processor as unknown as { logger: typeof logger }).logger = logger;
  });

  it('has queue = "email"', () => {
    expect(processor.queue).toBe('email');
  });

  it('process() resolves without throwing', async () => {
    const job = { name: 'email_verification' } as unknown as Job;
    await expect(processor.process(VERIFY_JOB, job)).resolves.toBeUndefined();
  });

  it('logs the template but NEVER the address, the subject or the raw token (RGPD, F-9)', async () => {
    const job = { name: 'email_verification' } as unknown as Job;
    await processor.process(VERIFY_JOB, job);

    const allLogs = (logger.log.mock.calls as [string][]).map(([msg]) => msg).join(' ');
    expect(allLogs).toContain('email_verification');
    // The address is personal data; a subject can carry a name or a title.
    expect(allLogs).not.toContain('yuki@test.com');
    expect(allLogs).not.toContain('Confirmez');
    // Must NOT log the verifyUrl/token (security: raw token is a credential)
    expect(allLogs).not.toContain('abc123');
    expect(allLogs).not.toContain('verifier-email');
  });
});

// ── EmailProcessor — transport delivery + metrics ─────────────────────────────

describe('EmailProcessor — transport and metrics', () => {
  let processor: EmailProcessor;
  let mockTransport: { send: jest.Mock };
  let mockMetrics: { incEmailSent: jest.Mock; incEmailFailed: jest.Mock };

  beforeEach(() => {
    mockTransport = { send: jest.fn().mockResolvedValue(undefined) };
    mockMetrics = { incEmailSent: jest.fn(), incEmailFailed: jest.fn() };
    processor = new EmailProcessor(
      mockTransport as unknown as EmailTransport,
      mockMetrics as unknown as MetricsService,
    );
  });

  it('process() calls transport.send once with rendered subject, html, text', async () => {
    const job = { name: 'email_verification' } as unknown as Job;
    await processor.process(VERIFY_JOB, job);

    expect(mockTransport.send).toHaveBeenCalledTimes(1);
    const sendArg = mockTransport.send.mock.calls[0][0] as {
      to: string;
      subject: string;
      html: string;
      text: string;
    };
    expect(sendArg.to).toBe('yuki@test.com');
    expect(sendArg.subject).toContain('Encre & Plume');
    expect(sendArg.html).toContain('<html');
    expect(sendArg.text).toContain('Yuki Moreau');
  });

  it('success path calls metrics.incEmailSent with template name', async () => {
    const job = { name: 'email_verification' } as unknown as Job;
    await processor.process(VERIFY_JOB, job);

    expect(mockMetrics.incEmailSent).toHaveBeenCalledWith('email_verification');
    expect(mockMetrics.incEmailFailed).not.toHaveBeenCalled();
  });

  it('throwing transport rethrows and calls metrics.incEmailFailed', async () => {
    mockTransport.send.mockRejectedValue(new Error('SMTP down'));
    const job = { name: 'email_verification' } as unknown as Job;

    await expect(processor.process(VERIFY_JOB, job)).rejects.toThrow('SMTP down');
    expect(mockMetrics.incEmailFailed).toHaveBeenCalledWith('email_verification');
    expect(mockMetrics.incEmailSent).not.toHaveBeenCalled();
  });
});

// ── F-12: Password reset email templates ──────────────────────────────────────

const RESET_PARAMS = {
  resetUrl: 'http://localhost:3000/reinitialiser-mot-de-passe?token=secret-token-xyz',
  displayName: 'Yuki Moreau',
};

describe('renderPasswordResetEmail', () => {
  it('returns a French subject containing "Réinitialisation" and "Encre & Plume"', () => {
    const { subject } = renderPasswordResetEmail(RESET_PARAMS);
    expect(subject).toContain('Réinitialisation');
    expect(subject).toContain('Encre & Plume');
  });

  it('body contains the displayName', () => {
    const { text } = renderPasswordResetEmail(RESET_PARAMS);
    expect(text).toContain('Yuki Moreau');
  });

  it('body contains the resetUrl', () => {
    const { text } = renderPasswordResetEmail(RESET_PARAMS);
    expect(text).toContain(RESET_PARAMS.resetUrl);
  });

  it('body warns that the link expires in 1 hour', () => {
    const { text } = renderPasswordResetEmail(RESET_PARAMS);
    expect(text).toContain('1 heure');
  });

  it('body includes a "not you" reassurance line', () => {
    const { text } = renderPasswordResetEmail(RESET_PARAMS);
    expect(text.toLowerCase()).toContain('ignorez');
  });
});

describe('renderPasswordChangedEmail', () => {
  it('returns a French subject indicating password was changed and mentions "Encre & Plume"', () => {
    const { subject } = renderPasswordChangedEmail({ displayName: 'Yuki Moreau' });
    expect(subject).toContain('modifié');
    expect(subject).toContain('Encre & Plume');
  });

  it('body contains the displayName', () => {
    const { text } = renderPasswordChangedEmail({ displayName: 'Yuki Moreau' });
    expect(text).toContain('Yuki Moreau');
  });
});

describe('EmailProcessor — password_reset and password_changed dispatch', () => {
  let processor: EmailProcessor;
  let logger: { log: jest.Mock; warn: jest.Mock };
  let mockTransport: { send: jest.Mock };

  beforeEach(() => {
    logger = { log: jest.fn(), warn: jest.fn() };
    mockTransport = { send: jest.fn().mockResolvedValue(undefined) };
    processor = new EmailProcessor(mockTransport as unknown as EmailTransport);
    (processor as unknown as { logger: typeof logger }).logger = logger;
  });

  const RESET_JOB: EmailJob = {
    to: 'yuki@test.com',
    template: 'password_reset',
    params: RESET_PARAMS,
  };

  const CHANGED_JOB: EmailJob = {
    to: 'yuki@test.com',
    template: 'password_changed',
    params: { displayName: 'Yuki Moreau' },
  };

  it('process() resolves for password_reset without throwing', async () => {
    const job = { name: 'password_reset' } as unknown as Job;
    await expect(processor.process(RESET_JOB, job)).resolves.toBeUndefined();
  });

  it('process() resolves for password_changed without throwing', async () => {
    const job = { name: 'password_changed' } as unknown as Job;
    await expect(processor.process(CHANGED_JOB, job)).resolves.toBeUndefined();
  });

  it('processor does NOT log resetUrl for password_reset (raw token is a credential)', async () => {
    const job = { name: 'password_reset' } as unknown as Job;
    await processor.process(RESET_JOB, job);

    const allLogs = (logger.log.mock.calls as [string][]).map(([msg]) => msg).join(' ');
    expect(allLogs).not.toContain('secret-token-xyz');
    expect(allLogs).not.toContain('reinitialiser-mot-de-passe');
  });

  it('processor logs the template (never the recipient) for password_reset', async () => {
    const job = { name: 'password_reset' } as unknown as Job;
    await processor.process(RESET_JOB, job);

    const allLogs = (logger.log.mock.calls as [string][]).map(([msg]) => msg).join(' ');
    expect(allLogs).not.toContain('yuki@test.com'); // RGPD: never the address
    expect(allLogs).toContain('password_reset');
  });
});

// ── F-16 × F-15: what the processor checks at DISPATCH time ─────────────────────

describe('EmailProcessor — dispatch: the account now, the send ledger, the daily cap', () => {
  const KEY = '__test_optout__' as EmailTemplateKey;
  const JOB: EmailJob = { to: 'old@test.com', accountId: 'acc-1', template: KEY, params: { displayName: 'Aya' }, idempotencyKey: 'evt-1-acc-1' };
  const env = { WEB_ORIGIN: process.env['WEB_ORIGIN'], NEXT_PUBLIC_API_URL: process.env['NEXT_PUBLIC_API_URL'] };
  let transport: { send: jest.Mock };
  let prefs: { recipient: jest.Mock };
  let redis: { setNxOrThrow: jest.Mock; getOrThrow: jest.Mock; set: jest.Mock; setOrThrow: jest.Mock; delIfEquals: jest.Mock; incr: jest.Mock; expire: jest.Mock; zaddLex: jest.Mock; hincrby: jest.Mock };
  let processor: EmailProcessor;
  const run = (job: EmailJob = JOB) => processor.process(job, { name: job.template } as unknown as Job);
  const sent = () => transport.send.mock.calls[0]?.[0] as { to: string; headers?: Record<string, string>; html: string; text: string } | undefined;

  beforeEach(() => {
    (EMAIL_TEMPLATES as Record<string, unknown>)[KEY] = { key: KEY, group: 'engagement', mandatory: false, pref: 'applications' };
    process.env['WEB_ORIGIN'] = 'https://web.test';
    process.env['NEXT_PUBLIC_API_URL'] = 'https://api.test';
    transport = { send: jest.fn().mockResolvedValue(undefined) };
    prefs = { recipient: jest.fn().mockResolvedValue({ accountId: 'acc-1', email: 'aya@test.com', unsubscribeToken: 'OPAQUEKEY.applications' }) };
    redis = {
      setNxOrThrow: jest.fn().mockResolvedValue(true),
      getOrThrow: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      setOrThrow: jest.fn().mockResolvedValue(undefined),
      delIfEquals: jest.fn().mockResolvedValue(undefined),
      incr: jest.fn().mockResolvedValue(1),
      expire: jest.fn().mockResolvedValue(undefined),
      zaddLex: jest.fn().mockResolvedValue(true),
      hincrby: jest.fn().mockResolvedValue(1),
    };
    processor = new EmailProcessor(transport as unknown as EmailTransport, undefined, prefs as unknown as NotificationPreferencesService, redis as never);
  });

  afterEach(() => {
    delete (EMAIL_TEMPLATES as Record<string, unknown>)[KEY];
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  describe('the account, read again when sending', () => {
    it('an opt-out made after the enqueue still wins: nothing is sent', async () => {
      prefs.recipient.mockResolvedValue(null);
      await run();
      expect(prefs.recipient).toHaveBeenCalledWith('acc-1', 'applications');
      expect(transport.send).not.toHaveBeenCalled();
    });

    it('goes to the account\'s CURRENT address (an address change between enqueue and send never checks the wrong account)', async () => {
      await run();
      expect(sent()!.to).toBe('aya@test.com');
    });

    it('carries List-Unsubscribe (one-click API URL) + List-Unsubscribe-Post, the footer link: the opaque token only', async () => {
      await run();
      const msg = sent()!;
      expect(msg.headers!['List-Unsubscribe']).toBe('<https://api.test/unsubscribe/one-click?token=OPAQUEKEY.applications>');
      expect(msg.headers!['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
      expect(msg.html).toContain('https://web.test/desabonnement?token=OPAQUEKEY.applications');
      expect(msg.text).toContain('https://web.test/desabonnement?token=OPAQUEKEY.applications');
      expect(`${msg.headers!['List-Unsubscribe']}${msg.html}`).not.toContain('acc-1');
    });

    it('a mandatory e-mail by account: the current address, no preference, no unsubscribe header; an erased account gets nothing', async () => {
      prefs.recipient.mockResolvedValue({ accountId: 'acc-1', email: 'new@test.com' });
      await run({ ...VERIFY_JOB, accountId: 'acc-1' });
      expect(prefs.recipient).toHaveBeenCalledWith('acc-1', undefined);
      expect(sent()!.to).toBe('new@test.com');
      expect(sent()!.headers).toBeUndefined();
      transport.send.mockClear();
      prefs.recipient.mockResolvedValue(null);
      await run({ ...VERIFY_JOB, accountId: 'acc-1' });
      expect(transport.send).not.toHaveBeenCalled();
    });

    it('a mandatory e-mail by address only (a visitor, the staff inbox) goes as queued, no account read', async () => {
      await run(VERIFY_JOB);
      expect(prefs.recipient).not.toHaveBeenCalled();
      expect(sent()!.to).toBe('yuki@test.com');
    });

    it('an opt-out e-mail with no account id is never sent (it cannot be checked nor unsubscribed)', async () => {
      await run({ ...JOB, accountId: undefined });
      expect(transport.send).not.toHaveBeenCalled();
    });

    it('an opt-out e-mail without the preferences wired fails loudly instead of ignoring the opt-out', async () => {
      const unwired = new EmailProcessor(transport as unknown as EmailTransport);
      await expect(unwired.process(JOB, { name: KEY } as unknown as Job)).rejects.toThrow(/preferences/i);
      expect(transport.send).not.toHaveBeenCalled();
    });
  });

  describe('the send ledger (Redis SET NX on the idempotency key): a re-run never re-sends, a crash never loses', () => {
    it(`claims the key as PENDING for ${PENDING_CLAIM_TTL_S} s, then marks it sent for 7 days only once the send succeeded`, async () => {
      await run();
      expect(redis.setNxOrThrow).toHaveBeenCalledWith('email-sent:evt-1-acc-1', expect.stringMatching(/^pending:/), PENDING_CLAIM_TTL_S);
      expect(transport.send).toHaveBeenCalledTimes(1);
      expect(redis.setOrThrow).toHaveBeenCalledWith('email-sent:evt-1-acc-1', 'sent', 7 * 24 * 3600);
      expect(transport.send.mock.invocationCallOrder[0]).toBeLessThan(redis.setOrThrow.mock.invocationCallOrder[0]);
    });

    it('already SENT (a re-run fan-out, a re-queued digest page, a re-added completed job): skipped quietly', async () => {
      redis.setNxOrThrow.mockResolvedValue(false);
      redis.getOrThrow.mockResolvedValue('sent');
      await expect(run()).resolves.toBeUndefined();
      expect(transport.send).not.toHaveBeenCalled();
    });

    it('THE CRASH WINDOW: a worker died between its claim and the send; the stalled retry finds a pending claim, fails retryably (no send, no loss), and once the claim lapses the next retry sends', async () => {
      // 1. The crashed attempt left `pending:<its uuid>` behind (no release, no « sent »).
      redis.setNxOrThrow.mockResolvedValueOnce(false);
      redis.getOrThrow.mockResolvedValueOnce('pending:crashed-worker');
      await expect(run()).rejects.toThrow(/in progress/);
      expect(transport.send).not.toHaveBeenCalled();
      expect(redis.delIfEquals).not.toHaveBeenCalled(); // never releases someone else's claim
      // 2. PENDING_CLAIM_TTL_S later the claim has expired by itself: the retry claims it and sends.
      redis.setNxOrThrow.mockResolvedValueOnce(true);
      await run();
      expect(transport.send).toHaveBeenCalledTimes(1);
      expect(redis.setOrThrow).toHaveBeenCalledWith('email-sent:evt-1-acc-1', 'sent', 7 * 24 * 3600);
    });

    it('the e-mail job retries for longer than a pending claim lives, so a crash only delays the send', () => {
      const backoff = Array.from({ length: EMAIL_RETRY.attempts - 1 }, (_, i) => EMAIL_RETRY.backoffMs * 2 ** i).reduce((a, b) => a + b, 0);
      expect(backoff).toBeGreaterThan(2 * PENDING_CLAIM_TTL_S * 1000);
    });

    it('the « sent » mark is written STRICTLY (setOrThrow), retried in the job on a Redis blip', async () => {
      redis.setOrThrow.mockRejectedValueOnce(new Error('blip')).mockResolvedValueOnce(undefined);
      await run();
      expect(redis.setOrThrow).toHaveBeenCalledTimes(2);
      expect(redis.setOrThrow).toHaveBeenLastCalledWith('email-sent:evt-1-acc-1', 'sent', 7 * 24 * 3600);
      expect(redis.set).not.toHaveBeenCalled(); // never the fail-open write
    });

    it('the mark still failing after its tries: one error log (the key, no address), the job COMPLETES, the claim is kept', async () => {
      redis.setOrThrow.mockRejectedValue(new Error('down'));
      const error = jest.spyOn(processor.logger, 'error').mockImplementation(() => undefined);
      await expect(run()).resolves.toBeUndefined(); // never throw after a delivered e-mail: a retry would resend it
      expect(redis.setOrThrow).toHaveBeenCalledTimes(SENT_MARK_TRIES);
      expect(transport.send).toHaveBeenCalledTimes(1);
      expect(redis.delIfEquals).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledTimes(1);
      expect(error.mock.calls[0][0]).toContain('email-sent:evt-1-acc-1');
      expect(error.mock.calls[0][0]).not.toContain('aya@test.com');
    });

    it('a metrics error after a delivered e-mail never fails the job nor releases the claim (no resend)', async () => {
      const metrics = { incEmailSent: jest.fn(() => { throw new Error('registry'); }), incEmailFailed: jest.fn() };
      processor = new EmailProcessor(transport as unknown as EmailTransport, metrics as never, prefs as unknown as NotificationPreferencesService, redis as never);
      jest.spyOn(processor.logger, 'error').mockImplementation(() => undefined);
      await expect(run()).resolves.toBeUndefined();
      expect(transport.send).toHaveBeenCalledTimes(1);
      expect(redis.delIfEquals).not.toHaveBeenCalled();
      expect(metrics.incEmailFailed).not.toHaveBeenCalled();
      expect(redis.setOrThrow).toHaveBeenCalledWith('email-sent:evt-1-acc-1', 'sent', 7 * 24 * 3600);
    });

    it('a failed send releases ITS claim (the retry may send), and rethrows; nothing is marked sent', async () => {
      transport.send.mockRejectedValue(new Error('SMTP down'));
      await expect(run()).rejects.toThrow('SMTP down');
      const token = redis.setNxOrThrow.mock.calls[0][1];
      expect(redis.delIfEquals).toHaveBeenCalledWith('email-sent:evt-1-acc-1', token);
      expect(redis.setOrThrow).not.toHaveBeenCalled();
    });

    it('Redis unreachable: sends anyway (a duplicate beats a lost e-mail, like the worker\'s own guard)', async () => {
      redis.setNxOrThrow.mockRejectedValue(new Error('ECONNREFUSED'));
      await run();
      expect(transport.send).toHaveBeenCalledTimes(1);
    });

    it('a job without an idempotency key is not ledgered', async () => {
      await run({ ...JOB, idempotencyKey: undefined });
      expect(redis.setNxOrThrow).not.toHaveBeenCalled();
    });
  });

  describe('the daily cap on opt-out e-mails: past it, the e-mail folds into the next digest', () => {
    it(`counts per person per day (EMAIL_DAILY_CAP = ${EMAIL_DAILY_CAP}), the counter expiring after two days`, async () => {
      await run();
      expect(redis.incr).toHaveBeenCalledWith(expect.stringMatching(/^email-cap:acc-1:\d{4}-\d{2}-\d{2}$/));
      expect(redis.expire).toHaveBeenCalledWith(expect.stringMatching(/^email-cap:acc-1:/), 2 * 24 * 3600);
      expect(transport.send).toHaveBeenCalledTimes(1);
    });

    it('over the cap: not sent, folded into the digest of the coming Monday (the person, then the count per template)', async () => {
      redis.incr.mockResolvedValue(EMAIL_DAILY_CAP + 1);
      await run();
      expect(transport.send).not.toHaveBeenCalled();
      expect(redis.zaddLex).toHaveBeenCalledWith(expect.stringMatching(/^digest-fold:\d{4}-\d{2}-\d{2}$/), 'acc-1');
      expect(redis.hincrby).toHaveBeenCalledWith(expect.stringMatching(/^digest-fold:\d{4}-\d{2}-\d{2}:acc-1$/), KEY, 1);
    });

    it('a folded e-mail counts as delivered in the ledger: a retried folded job is skipped, never counted twice', async () => {
      redis.incr.mockResolvedValue(EMAIL_DAILY_CAP + 1);
      await run();
      expect(redis.setOrThrow).toHaveBeenCalledWith('email-sent:evt-1-acc-1', 'sent', 7 * 24 * 3600);
      redis.incr.mockClear();
      redis.setNxOrThrow.mockResolvedValue(false);
      redis.getOrThrow.mockResolvedValue('sent');
      await run();
      expect(redis.incr).not.toHaveBeenCalled();
    });

    it('the fold failed (Redis answered fail-open): the e-mail is SENT rather than dropped', async () => {
      redis.incr.mockResolvedValue(EMAIL_DAILY_CAP + 1);
      redis.hincrby.mockResolvedValue(0); // fail-open answer
      await run();
      expect(transport.send).toHaveBeenCalledTimes(1);
      redis.hincrby.mockResolvedValue(1);
      redis.zaddLex.mockResolvedValue(false); // the person could not be listed for the digest
      transport.send.mockClear();
      await run();
      expect(transport.send).toHaveBeenCalledTimes(1);
    });

    it('a mandatory e-mail and the digest itself are never capped', async () => {
      prefs.recipient.mockResolvedValue({ accountId: 'acc-1', email: 'aya@test.com', unsubscribeToken: 'K.digest' });
      await run({ to: 'aya@test.com', accountId: 'acc-1', template: 'activity_digest', params: { displayName: 'Aya', summary: 'Messages : 2', url: 'u' } });
      await run({ ...VERIFY_JOB, accountId: 'acc-1' });
      expect(redis.incr).not.toHaveBeenCalled();
      expect(transport.send).toHaveBeenCalledTimes(2);
    });
  });
});

describe('EmailProcessor — stalls (F-16): a crashed worker\'s job comes back within the retry budget', () => {
  it('declares its BullMQ worker options: a lock renewed while alive, and several stall recoveries before failing', () => {
    const p = new EmailProcessor({ send: jest.fn() } as unknown as EmailTransport);
    expect(p.workerOptions.maxStalledCount).toBeGreaterThanOrEqual(2);
    expect(p.workerOptions.lockDuration).toBe(60_000);
    // A stalled job is seen within about a lock + a stall check, far inside the pending claim.
    expect(p.workerOptions.lockDuration + 30_000).toBeLessThan(PENDING_CLAIM_TTL_S * 1000);
  });
});
