import { createHash } from 'node:crypto';
import { emailDenylistSecret, emailHash, emailUnavailable, normaliseEmail } from './email-denylist';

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
    expect(emailHash('yuki+1@example.fr', PROD)).not.toBe(emailHash('yuki@example.fr', PROD)); // other domains: trim + lower only
  });

  it('ruling 2026-12-15: Gmail folding (dots and +suffix dropped, googlemail.com is gmail.com), for those two domains only', () => {
    expect(normaliseEmail(' John.Doe+promo@GMail.com ')).toBe('johndoe@gmail.com');
    expect(normaliseEmail('j.o.h.n.doe@googlemail.com')).toBe('johndoe@gmail.com');
    expect(normaliseEmail('john.doe+a+b@gmail.com')).toBe('johndoe@gmail.com');
    expect(normaliseEmail('John.Doe+promo@Example.fr')).toBe('john.doe+promo@example.fr');
    expect(normaliseEmail('john.doe@gmail.com.evil.fr')).toBe('john.doe@gmail.com.evil.fr');
    expect(normaliseEmail('no-at-sign')).toBe('no-at-sign');
    expect(normaliseEmail(' ÉLODIE.Æøå@Exemple.FR ')).toBe('élodie.æøå@exemple.fr'); // non-ASCII: JS and a UTF-8 DB ctype agree
    expect(emailHash('John.Doe+x@googlemail.com', PROD)).toBe(emailHash('johndoe@gmail.com', PROD));
  });

  it('refuses to run in production without a strong secret (checked at boot); a dev default elsewhere', () => {
    expect(() => emailDenylistSecret({ NODE_ENV: 'production' })).toThrow(/EMAIL_DENYLIST_SECRET/);
    expect(() => emailDenylistSecret({ NODE_ENV: 'production', EMAIL_DENYLIST_SECRET: 'short' })).toThrow(/EMAIL_DENYLIST_SECRET/);
    expect(emailDenylistSecret(PROD)).toBe(PROD.EMAIL_DENYLIST_SECRET);
    expect(emailDenylistSecret({ NODE_ENV: 'test' })).toEqual(expect.any(String));
  });

  it('no ban oracle: a denylisted address is « unavailable » exactly like a taken one (one answer for both)', async () => {
    const db = { $queryRaw: jest.fn().mockResolvedValue([]), bannedEmail: { findFirst: jest.fn().mockResolvedValue({ id: 'b1' }) } };
    await expect(emailUnavailable(db as never, 'Yuki@example.fr')).resolves.toBe(true);
    expect(db.bannedEmail.findFirst).toHaveBeenCalledWith({ where: { emailHash: emailHash('yuki@example.fr') }, select: { id: true } });
    db.bannedEmail.findFirst.mockResolvedValue(null);
    await expect(emailUnavailable(db as never, 'other@example.fr')).resolves.toBe(false);
    db.$queryRaw.mockResolvedValue([{ id: 'a1' }]); // taken in its normal form (an indexed lookup on ep_email_key)
    await expect(emailUnavailable(db as never, 'OTHER@example.fr')).resolves.toBe(true);
    const sql = (db.$queryRaw.mock.calls[2][0] as string[]).join('?');
    expect(sql).toContain('ep_email_key(email)');
    expect(db.$queryRaw.mock.calls[2]).toContain('other@example.fr');
  });

  it('no timing oracle: BOTH lookups run every time, always in the same order (taken, then denylist), whatever the answer', async () => {
    for (const [taken, banned] of [[[{ id: 'a1' }], { id: 'b1' }], [[{ id: 'a1' }], null], [[], { id: 'b1' }], [[], null]] as const) {
      const db = { $queryRaw: jest.fn().mockResolvedValue(taken), bannedEmail: { findFirst: jest.fn().mockResolvedValue(banned) } };
      await emailUnavailable(db as never, 'yuki@example.fr');
      expect(db.$queryRaw).toHaveBeenCalledTimes(1);
      expect(db.bannedEmail.findFirst).toHaveBeenCalledTimes(1);
      expect(db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(db.bannedEmail.findFirst.mock.invocationCallOrder[0]);
    }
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
