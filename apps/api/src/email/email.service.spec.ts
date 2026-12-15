// F-16 + F-15: EmailService.send() unit tests.
import { EMAIL_TEMPLATES, NOTIFICATION_TYPE_META } from '@encre-et-plume/shared';
import type { EmailTemplateKey } from '@encre-et-plume/shared';
import { EMAIL_RETRY, EmailService } from './email.service';
import type { QueueService } from '../queue/queue.service';
import type { NotificationPreferencesService } from '../preferences/preferences.service';
import type { PrismaService } from '../prisma/prisma.service';

/** A throwaway opt-out entry: the catalog has real ones, but this keeps the gate test independent of them. */
function withFakeOptOut(key: string, run: (k: EmailTemplateKey) => Promise<void>): Promise<void> {
  const k = key as EmailTemplateKey;
  (EMAIL_TEMPLATES as Record<string, unknown>)[k] = { key: k, group: 'engagement', mandatory: false, pref: 'applications' };
  return run(k).finally(() => delete (EMAIL_TEMPLATES as Record<string, unknown>)[k]);
}

describe('EmailService.send', () => {
  let service: EmailService;
  let queueService: { enqueue: jest.Mock };
  let preferences: { recipient: jest.Mock };
  let prisma: { account: { findFirst: jest.Mock } };

  beforeEach(() => {
    queueService = { enqueue: jest.fn().mockResolvedValue(undefined) };
    preferences = { recipient: jest.fn().mockResolvedValue({ accountId: 'acc-1', email: 'yuki@test.com' }) };
    prisma = { account: { findFirst: jest.fn() } };
    service = new EmailService(
      queueService as unknown as QueueService,
      preferences as unknown as NotificationPreferencesService,
      prisma as unknown as PrismaService,
    );
  });

  it('throws for an unknown template key', async () => {
    await expect(
      service.send('unknown_template' as 'welcome', 'user@test.com', { displayName: 'Test' }),
    ).rejects.toThrow();
  });

  it('enqueues one email job for a known Compte template', async () => {
    await service.send('welcome', 'yuki@test.com', { displayName: 'Yuki' });

    expect(queueService.enqueue).toHaveBeenCalledTimes(1);
    const [queue, jobName, data] = queueService.enqueue.mock.calls[0] as [
      string,
      string,
      { to: string; template: string; params: Record<string, string> },
    ];
    expect(queue).toBe('email');
    expect(jobName).toBe('welcome');
    expect(data.to).toBe('yuki@test.com');
    expect(data.template).toBe('welcome');
    expect(data.params).toMatchObject({ displayName: 'Yuki' });
  });

  it('F-16: every e-mail job retries patiently (8 attempts from 30 s, doubling), so a crashed send is retried after its pending claim lapses', async () => {
    await service.send('welcome', 'yuki@test.com', { displayName: 'Yuki' });
    const [, , , opts] = queueService.enqueue.mock.calls[0] as [string, string, unknown, { attempts: number; backoffMs: number }];
    expect(opts).toMatchObject({ attempts: EMAIL_RETRY.attempts, backoffMs: EMAIL_RETRY.backoffMs });
    expect(EMAIL_RETRY).toEqual({ attempts: 8, backoffMs: 30_000 });
  });

  it('forwards idempotencyKey to enqueue options', async () => {
    await service.send('email_verification', 'yuki@test.com', { displayName: 'Yuki', verifyUrl: 'http://x' }, { idempotencyKey: 'key-123' });

    const [, , , opts] = queueService.enqueue.mock.calls[0] as [string, string, unknown, { idempotencyKey?: string }];
    expect(opts?.idempotencyKey).toBe('key-123');
  });

  it('mandatory template always enqueues, the preferences are not even read (BE-5 / F-15)', async () => {
    preferences.recipient.mockResolvedValue(null); // would be « opted out »
    await service.send('password_reset', 'yuki@test.com', { displayName: 'Yuki', resetUrl: 'http://x' });
    expect(queueService.enqueue).toHaveBeenCalledTimes(1);
    expect(preferences.recipient).not.toHaveBeenCalled();
  });

  it('non-mandatory template is skipped when the person opted out of ITS category (BE-5 / F-15)', () =>
    withFakeOptOut('__test_engagement__', async (k) => {
      preferences.recipient.mockResolvedValue(null);
      await service.send(k, 'yuki@test.com', {} as never, { accountId: 'acc-1' });
      expect(preferences.recipient).toHaveBeenCalledWith('acc-1', 'applications');
      expect(queueService.enqueue).not.toHaveBeenCalled();
    }));

  it('non-mandatory template is sent when the person has not opted out, the account id IN the job (BE-5 / F-15)', () =>
    withFakeOptOut('__test_engagement_2__', async (k) => {
      await service.send(k, 'yuki@test.com', {} as never, { accountId: 'acc-1', idempotencyKey: 'k-9' });
      const [, , data, opts] = queueService.enqueue.mock.calls[0] as [string, string, Record<string, unknown>, { idempotencyKey: string }];
      expect(data).toMatchObject({ to: 'yuki@test.com', accountId: 'acc-1', idempotencyKey: 'k-9' });
      expect(opts.idempotencyKey).toBe('k-9');
    }));

  it('an opt-out e-mail is always addressed by account: without an account id it is refused, never queued', () =>
    withFakeOptOut('__test_engagement_4__', async (k) => {
      await expect(service.send(k, 'yuki@test.com', {} as never)).rejects.toThrow(/account/);
      expect(queueService.enqueue).not.toHaveBeenCalled();
    }));

  it('enqueues email_verification with correct params shape', async () => {
    await service.send('email_verification', 'yuki@test.com', { displayName: 'Yuki', verifyUrl: 'http://verify' });

    const [, , data] = queueService.enqueue.mock.calls[0] as [string, string, { to: string; template: string; params: Record<string, string> }];
    expect(data.template).toBe('email_verification');
    expect(data.params['displayName']).toBe('Yuki');
    expect(data.params['verifyUrl']).toBe('http://verify');
  });
});

describe('EmailService.sendToAccount', () => {
  let service: EmailService;
  let queueService: { enqueue: jest.Mock };
  let preferences: { recipient: jest.Mock };
  let prisma: { account: { findFirst: jest.Mock } };

  beforeEach(() => {
    queueService = { enqueue: jest.fn().mockResolvedValue(undefined) };
    preferences = { recipient: jest.fn().mockResolvedValue({ accountId: 'acc-1', email: 'aya@test.com' }) };
    prisma = { account: { findFirst: jest.fn().mockResolvedValue({ email: 'aya@test.com', displayName: 'Aya' }) } };
    service = new EmailService(
      queueService as unknown as QueueService,
      preferences as unknown as NotificationPreferencesService,
      prisma as unknown as PrismaService,
    );
  });

  it('addresses the account by id, greets it by its display name, keeps the idempotency key', async () => {
    await service.sendToAccount('data_export_ready', 'acc-1', {}, { idempotencyKey: 'k-1' });
    expect(prisma.account.findFirst).toHaveBeenCalledWith({
      where: { id: 'acc-1', deletedAt: null },
      select: { email: true, displayName: true },
    });
    const [, , data, opts] = queueService.enqueue.mock.calls[0] as [string, string, { to: string; accountId: string; params: Record<string, string> }, { idempotencyKey: string }];
    expect(data.to).toBe('aya@test.com');
    expect(data.accountId).toBe('acc-1'); // the processor re-reads THIS account at send time
    expect(data.params['displayName']).toBe('Aya');
    expect(opts.idempotencyKey).toBe('k-1');
  });

  it('an erased (or unknown) account gets nothing', async () => {
    prisma.account.findFirst.mockResolvedValue(null);
    await service.sendToAccount('data_export_ready', 'gone', {});
    expect(queueService.enqueue).not.toHaveBeenCalled();
  });

  it('an opt-out e-mail never goes to a banned account (it cannot use the platform); a mandatory one still does', () =>
    withFakeOptOut('__test_engagement_3__', async (k) => {
      await service.sendToAccount(k, 'acc-1', {} as never);
      expect(prisma.account.findFirst).toHaveBeenLastCalledWith(
        expect.objectContaining({ where: { id: 'acc-1', deletedAt: null, bannedAt: null } }),
      );
      await service.sendToAccount('data_export_ready', 'acc-1', {});
      expect(prisma.account.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: 'acc-1', deletedAt: null } }));
    }));
});

describe('EMAIL_TEMPLATES — catalog integrity', () => {
  it('every opt-out e-mail names an existing, non-mandatory preference category (its unsubscribe link turns it off)', () => {
    for (const entry of Object.values(EMAIL_TEMPLATES)) {
      if (entry.mandatory) continue;
      const meta = NOTIFICATION_TYPE_META[entry.pref];
      expect(meta).toBeDefined();
      expect(meta.mandatory).toBe(false);
    }
  });

  it('every entry is keyed by its own key', () => {
    for (const [k, entry] of Object.entries(EMAIL_TEMPLATES)) expect(entry.key).toBe(k);
  });
});
