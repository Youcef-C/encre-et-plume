/**
 * AD-6 fix round 2 against a REAL Postgres (:5436; :5433 is another project's, never written to): sign-up refuses every
 * variant of a live address (its normal form, ep_email_key), so nobody may be locked out of an account by typing such a
 * variant. Login, the password reset and the verification re-send try the exact address first, then the normal form when
 * exactly ONE account holds it; with several, the exact address only (never a guess between two people). Skips when the
 * database is unreachable.
 */
import { randomUUID } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { AuthService } from './auth.service';
import { PasswordResetService } from './password-reset.service';
import { EmailVerificationService } from './email-verification.service';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
const made: string[] = [];
const PASSWORD = 'password123';

const mail = { send: jest.fn().mockResolvedValue(undefined) };
const redis = { set: jest.fn().mockResolvedValue(undefined) };
const auth = new AuthService(prisma as never, {} as never, new JwtService({ secret: 'test-secret' }), {} as never, {} as never, redis as never);
const reset = new PasswordResetService(prisma as never, mail as never, redis as never);
const verification = new EmailVerificationService(prisma as never, mail as never, redis as never);

let hash: string;
const account = async (email: string, verified = true) => {
  const a = await prisma.account.create({
    data: { displayName: `Lookup ${tag}`, email, passwordHash: hash, profileSlug: `lookup-${made.length}-${tag}`, emailVerifiedAt: verified ? new Date() : null },
  });
  made.push(a.id);
  return a;
};
const signedIn = async (email: string) => {
  const r = await auth.login({ email, password: PASSWORD } as never);
  return 'account' in r ? r.account.id : null;
};

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT ep_email_key('a@b.c')`;
    dbAvailable = true;
  } catch {
    console.warn('email-lookup.integration: database unreachable (or not migrated), skipping');
    return;
  }
  hash = await bcrypt.hash(PASSWORD, 4);
});

afterAll(async () => {
  if (dbAvailable && made.length) {
    await prisma.passwordResetToken.deleteMany({ where: { accountId: { in: made } } });
    await prisma.emailVerificationToken.deleteMany({ where: { accountId: { in: made } } });
    await prisma.account.deleteMany({ where: { id: { in: made } } });
  }
  await prisma.$disconnect();
});

describe('AD-6 fix round 2: a variant of one\'s own address signs in, resets and re-verifies (no lockout)', () => {
  it('login: the exact address, then the one account holding its normal form (case, spaces, Gmail)', async () => {
    if (!dbAvailable) return;
    const mixed = await account(`Jean.${tag}@Exemple.FR`);
    const gmail = await account(`jean.dupont.${tag}@gmail.com`);
    expect(await signedIn(`Jean.${tag}@Exemple.FR`)).toBe(mixed.id);
    expect(await signedIn(`jean.${tag}@exemple.fr`)).toBe(mixed.id);
    expect(await signedIn(`jeandupont${tag}+manga@googlemail.com`)).toBe(gmail.id);
    await expect(auth.login({ email: `jean.${tag}@exemple.fr`, password: 'wrong-password' } as never)).rejects.toThrow(UnauthorizedException);
  });

  it('login: two accounts sharing a normal form sign in with their exact address only, never a variant', async () => {
    if (!dbAvailable) return;
    const upper = await account(`Twin.${tag}@Exemple.fr`);
    const lower = await account(`twin.${tag}@exemple.fr`);
    expect(await signedIn(`Twin.${tag}@Exemple.fr`)).toBe(upper.id);
    expect(await signedIn(`twin.${tag}@exemple.fr`)).toBe(lower.id);
    await expect(signedIn(`TWIN.${tag}@EXEMPLE.FR`)).rejects.toThrow(UnauthorizedException);
  });

  it('password reset: a variant reaches the one account holding it (the mail goes to the stored address); twins, exact only', async () => {
    if (!dbAvailable) return;
    const mixed = await account(`Reset.${tag}@Exemple.FR`);
    mail.send.mockClear();
    await reset.requestReset(` reset.${tag}@exemple.fr `.trim());
    expect(await prisma.passwordResetToken.count({ where: { accountId: mixed.id } })).toBe(1);
    expect(mail.send).toHaveBeenCalledWith('password_reset', mixed.email, expect.any(Object));
    const [a, b] = [await account(`Pair.${tag}@exemple.fr`), await account(`pair.${tag}@exemple.fr`)];
    await reset.requestReset(`PAIR.${tag}@EXEMPLE.FR`);
    expect(await prisma.passwordResetToken.count({ where: { accountId: { in: [a.id, b.id] } } })).toBe(0);
    await reset.requestReset(`pair.${tag}@exemple.fr`);
    expect(await prisma.passwordResetToken.count({ where: { accountId: b.id } })).toBe(1);
  });

  it('verification re-send: a variant reaches the one unverified account holding it', async () => {
    if (!dbAvailable) return;
    const unverified = await account(`marie.curie.${tag}@gmail.com`, false);
    mail.send.mockClear();
    await verification.requestByEmail(`MarieCurie${tag}@gmail.com`);
    expect(await prisma.emailVerificationToken.count({ where: { accountId: unverified.id } })).toBe(1);
    expect(mail.send).toHaveBeenCalledWith('email_verification', unverified.email, expect.any(Object));
  });
});
