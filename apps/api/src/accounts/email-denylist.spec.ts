import { createHash } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { EMAIL_REFUSED_MESSAGE, assertEmailAllowed, emailDenylistSecret, emailHash } from './email-denylist';

const PROD = { NODE_ENV: 'production', EMAIL_DENYLIST_SECRET: 'k'.repeat(32) };

describe('email denylist (AD-6 × F-14: no re-signup after a ban)', () => {
  it('keys the hash with the secret: never a plain hash of the address, another secret gives another hash', () => {
    const h = emailHash('yuki@example.fr', PROD);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toBe(createHash('sha256').update('yuki@example.fr').digest('hex'));
    expect(h).not.toBe(emailHash('yuki@example.fr', { ...PROD, EMAIL_DENYLIST_SECRET: 'z'.repeat(32) }));
    expect(h).not.toContain('yuki');
  });

  it('normalises the address first: case and surrounding spaces do not escape it', () => {
    expect(emailHash('  Yuki@Example.FR ', PROD)).toBe(emailHash('yuki@example.fr', PROD));
    expect(emailHash('yuki+1@example.fr', PROD)).not.toBe(emailHash('yuki@example.fr', PROD));
  });

  it('refuses to run in production without a strong secret (checked at boot); a dev default elsewhere', () => {
    expect(() => emailDenylistSecret({ NODE_ENV: 'production' })).toThrow(/EMAIL_DENYLIST_SECRET/);
    expect(() => emailDenylistSecret({ NODE_ENV: 'production', EMAIL_DENYLIST_SECRET: 'short' })).toThrow(/EMAIL_DENYLIST_SECRET/);
    expect(emailDenylistSecret(PROD)).toBe(PROD.EMAIL_DENYLIST_SECRET);
    expect(emailDenylistSecret({ NODE_ENV: 'test' })).toEqual(expect.any(String));
  });

  it('a denylisted address gets the generic refusal, which never says why', async () => {
    const db = { bannedEmail: { findFirst: jest.fn().mockResolvedValue({ id: 'b1' }) } };
    const err = await assertEmailAllowed(db as never, 'Yuki@example.fr').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toEqual({ statusCode: 400, message: EMAIL_REFUSED_MESSAGE, error: 'EMAIL_REFUSED' });
    expect(EMAIL_REFUSED_MESSAGE).toBe('Cette adresse ne peut pas être utilisée.');
    expect(EMAIL_REFUSED_MESSAGE).not.toMatch(/bann|sanction/i);
    expect(db.bannedEmail.findFirst).toHaveBeenCalledWith({ where: { emailHash: emailHash('yuki@example.fr') }, select: { id: true } });
    db.bannedEmail.findFirst.mockResolvedValue(null);
    await expect(assertEmailAllowed(db as never, 'other@example.fr')).resolves.toBeUndefined();
  });
});

describe('AccountsModule boot (API and worker both load it)', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it('fails at boot in production without EMAIL_DENYLIST_SECRET', async () => {
    const { AccountsModule } = await import('./accounts.module');
    process.env['NODE_ENV'] = 'production';
    delete process.env['EMAIL_DENYLIST_SECRET'];
    expect(() => new AccountsModule().onModuleInit()).toThrow(/EMAIL_DENYLIST_SECRET/);
    process.env['EMAIL_DENYLIST_SECRET'] = 'k'.repeat(32);
    expect(() => new AccountsModule().onModuleInit()).not.toThrow();
  });
});
