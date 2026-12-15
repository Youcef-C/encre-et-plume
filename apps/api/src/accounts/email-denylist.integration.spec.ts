/**
 * Owner 2026-12-15 (AD-6 × F-14 × AD-13) against a REAL Postgres (:5436; :5433 is another project's, never written to):
 * a banned person cannot sign up again with the same e-mail, even after the account is erased. Only a keyed hash is
 * kept; an admin unban, or an appeal lifted through it, frees the address. Skips when the database is unreachable.
 */
import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { ANONYMIZED_DISPLAY_NAME } from '@encre-et-plume/shared';
import { applyBan, applyUnban } from './ban';
import { emailHash, emailUnavailable, normaliseEmail } from './email-denylist';
import { EmailChangeService } from '../security/email-change.service';
import { SanctionsService } from './sanctions.service';
import { AuthService } from '../auth/auth.service';
import { AccountErasureProcessor } from '../queue/processors/account-erasure.processor';
import { PERSONAL_MEDIA_KINDS } from '../media/media.service';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
const made: string[] = [];

const redis = { setOrThrow: jest.fn().mockResolvedValue(undefined), delOrThrow: jest.fn().mockResolvedValue(undefined) };
const stub = { enqueue: jest.fn().mockResolvedValue(undefined), send: jest.fn().mockResolvedValue(undefined), create: jest.fn().mockResolvedValue(undefined) };
const media = { deletePersonalMedia: jest.fn().mockResolvedValue(undefined), personalMediaWhere: async (ownerId: string) => ({ ownerId, kind: { in: PERSONAL_MEDIA_KINDS } }) };
const eraser = new AccountErasureProcessor(prisma as never, media as never, {} as never, stub as never, {} as never, stub as never);
const auth = new AuthService(
  prisma as never,
  { slugify: (s: string) => s, ensureUniqueSlug: async () => `denylist-again-${tag}` } as never,
  {} as never,
  { issueToken: jest.fn().mockResolvedValue(undefined) } as never,
  { currentVersion: jest.fn().mockResolvedValue(null) } as never,
  redis as never,
);
const bans = { guarded: (_: string, run: () => Promise<unknown>) => run(), sideEffects: jest.fn().mockResolvedValue(undefined) };
const sanctions = new SanctionsService(prisma as never, redis as never, stub as never, bans as never, {} as never, stub as never, {} as never);

const changer = new EmailChangeService(prisma as never, stub as never, { set: jest.fn() } as never);
const SIGNUP_TAKEN = { statusCode: 409, message: 'Cet e-mail est déjà utilisé', error: 'EMAIL_TAKEN' };
const CHANGE_TAKEN = { statusCode: 409, message: 'Cet e-mail est déjà utilisé.', error: 'EMAIL_TAKEN' };
const answer = (p: Promise<unknown>) => p.then(() => 'accepted', (e: { getResponse?: () => unknown }) => e.getResponse?.() ?? e);
const signup = (email: string) => auth.signup({ displayName: `Denylist ${tag}`, email, password: 'password123', birthdate: '1990-01-01', acceptCgu: true });
const account = async (name: string, role: 'admin' | 'utilisateur' = 'utilisateur') => {
  const a = await prisma.account.create({ data: { displayName: `Denylist ${name}`, email: `denylist-${name}-${tag}@example.test`, passwordHash: 'x', profileSlug: `denylist-${name}-${tag}`, role } });
  made.push(a.id);
  return a;
};
const ban = (adminId: string, userId: string) => prisma.$transaction((tx) => applyBan(tx, redis, adminId, userId, { reason: 'Harcèlement répété' }));
const erase = async (accountId: string) => {
  await prisma.account.update({ where: { id: accountId }, data: { deletedAt: new Date() } });
  await eraser.process({ accountId }, {} as never);
};

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1 FROM "BannedEmail" LIMIT 1`;
    dbAvailable = true;
  } catch {
    console.warn('email-denylist.integration: database unreachable (or not migrated), skipping');
  }
});

afterAll(async () => {
  if (dbAvailable && made.length) {
    await prisma.bannedEmail.deleteMany({ where: { accountId: { in: made } } });
    await prisma.appeal.deleteMany({ where: { userId: { in: made } } });
    await prisma.sanction.deleteMany({ where: { userId: { in: made } } });
    await prisma.userActionLog.deleteMany({ where: { OR: [{ actorId: { in: made } }, { targetId: { in: made } }] } });
    await prisma.notification.deleteMany({ where: { recipientId: { in: made } } });
    await prisma.consentRecord.deleteMany({ where: { accountId: { in: made } } });
    await prisma.profile.deleteMany({ where: { accountId: { in: made } } });
    await prisma.emailChangeToken.deleteMany({ where: { accountId: { in: made } } });
    await prisma.account.deleteMany({ where: { id: { in: made } } });
  }
  await prisma.$disconnect();
});

describe('owner 2026-12-15: no re-signup after a ban, even after the erasure', () => {
  it('the ban keeps a keyed hash of the address, never the address; the erasure keeps it; the same address (any case) is refused at sign-up', async () => {
    if (!dbAvailable) return;
    const admin = await account('admin', 'admin');
    const target = await account('target');
    await ban(admin.id, target.id);
    const rows = await prisma.bannedEmail.findMany({ where: { accountId: target.id } });
    expect(rows).toEqual([expect.objectContaining({ emailHash: emailHash(target.email) })]);
    expect(JSON.stringify(rows)).not.toContain(target.email);

    await erase(target.id);
    const tomb = await prisma.account.findUniqueOrThrow({ where: { id: target.id } });
    expect(tomb).toMatchObject({ displayName: ANONYMIZED_DISPLAY_NAME, email: `deleted+${target.id}@deleted.encre-et-plume.invalid` });
    expect(await prisma.bannedEmail.count({ where: { accountId: target.id } })).toBe(1); // survives the erasure

    const err = await signup(`  ${target.email.toUpperCase()} `.trim()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toEqual(SIGNUP_TAKEN); // exactly like a taken address
    expect(await prisma.account.count({ where: { email: { equals: target.email, mode: 'insensitive' } } })).toBe(0);

    // An admin unban (of the tombstone, by its id) frees the address: the sign-up goes through.
    await prisma.$transaction((tx) => applyUnban(tx, redis, admin.id, target.id, 'Erreur de modération'));
    expect(await prisma.bannedEmail.count({ where: { accountId: target.id } })).toBe(0);
    const again = await signup(target.email);
    made.push(again.account.id);
    expect(again.account.email).toBe(target.email);
  });

  it('a ban older than the denylist is denylisted by the erasure itself', async () => {
    if (!dbAvailable) return;
    const admin = await account('admin2', 'admin');
    const old = await account('old');
    await ban(admin.id, old.id);
    await prisma.bannedEmail.deleteMany({ where: { accountId: old.id } }); // as before this table existed
    await erase(old.id);
    expect(await prisma.bannedEmail.count({ where: { accountId: old.id, emailHash: emailHash(old.email) } })).toBe(1);
    await expect(emailUnavailable(prisma, old.email)).resolves.toBe(true);
  });

  it('an appeal lifted (AD-13) after the erasure frees the address too; an upheld one does not', async () => {
    if (!dbAvailable) return;
    const admin = await account('admin3', 'admin');
    const [kept, freed] = await Promise.all([account('kept'), account('freed')]);
    for (const p of [kept, freed]) {
      await ban(admin.id, p.id);
      await erase(p.id);
    }
    const appealOf = async (userId: string) => {
      const s = await prisma.sanction.findFirstOrThrow({ where: { userId, type: 'ban' } });
      return (await prisma.appeal.create({ data: { sanctionId: s.id, userId, message: 'Je conteste.' } })).id;
    };
    await sanctions.decide(admin.id, await appealOf(kept.id), { status: 'upheld', decisionNote: 'Les faits sont établis.' });
    await sanctions.decide(admin.id, await appealOf(freed.id), { status: 'lifted', decisionNote: 'Sanction disproportionnée.' });
    await expect(emailUnavailable(prisma, kept.email)).resolves.toBe(true);
    await expect(emailUnavailable(prisma, freed.email)).resolves.toBe(false);
  });

  it('no ban oracle (fix round 1): an erased banned address, a variant of a live banned one and a variant of a live free one all answer the same 409, at sign-up and at an e-mail change', async () => {
    if (!dbAvailable) return;
    const admin = await account('admin4', 'admin');
    const [erased, liveBanned, free] = await Promise.all([account('erased'), account('livebanned'), account('free')]);
    await ban(admin.id, erased.id);
    await erase(erased.id);
    await ban(admin.id, liveBanned.id);
    const requester = await prisma.account.create({
      data: { displayName: `Denylist req ${tag}`, email: `denylist-req-${tag}@example.test`, passwordHash: await bcrypt.hash('password123', 4), profileSlug: `denylist-req-${tag}` },
    });
    made.push(requester.id);
    const addresses = [erased.email, ` ${liveBanned.email.toUpperCase()} `, free.email.toUpperCase()];
    for (const a of addresses) {
      expect(await answer(signup(a))).toEqual(SIGNUP_TAKEN);
      expect(await answer(changer.request(requester.id, a, 'password123'))).toEqual(CHANGE_TAKEN);
    }
    expect(await prisma.account.count({ where: { displayName: `Denylist ${tag}`, email: { in: addresses.map((a) => a.trim()) } } })).toBe(0);
    // Changing only the case of one's own address is not « taken » by oneself.
    expect(await answer(changer.request(requester.id, requester.email.toUpperCase(), 'password123'))).toBe('accepted');
  });

  it('Gmail variants (ruling 2026-12-15) are one address: taken and denylisted alike; the SQL ep_email_key agrees with normaliseEmail', async () => {
    if (!dbAvailable) return;
    const live = await prisma.account.create({ data: { displayName: `Denylist gm ${tag}`, email: `Jean.Dupont.${tag}@gmail.com`, passwordHash: 'x', profileSlug: `denylist-gm-${tag}` } });
    made.push(live.id);
    expect(await answer(signup(`jeandupont${tag}+manga@googlemail.com`))).toEqual(SIGNUP_TAKEN);
    const inputs = [` John.Doe+promo@GMail.com `, 'j.o.h.n@googlemail.com', 'a.b+c+d@gmail.com', 'John.Doe+x@Example.FR', 'x@gmail.com.evil.fr', 'no-at-sign', 'a@b@gmail.com', `deleted+${live.id}@deleted.encre-et-plume.invalid`, ' ÉLODIE.Æøå@Exemple.FR '];
    for (const e of inputs) {
      const [{ key }] = await prisma.$queryRaw<{ key: string }[]>`SELECT ep_email_key(${e}) AS key`;
      expect(key).toBe(normaliseEmail(e));
    }
    // The non-ASCII parity above holds only under a UTF-8 ctype (production must use one, see ep_email_key's comment).
    const [{ ctype }] = await prisma.$queryRaw<{ ctype: string }[]>`SELECT datctype AS ctype FROM pg_database WHERE datname = current_database()`;
    expect(ctype.toLowerCase()).toMatch(/utf-?8/);
    // The taken lookup can use its index (no sequential scan of Account).
    const plan = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
      return tx.$queryRaw<{ 'QUERY PLAN': string }[]>`EXPLAIN SELECT id FROM "Account" WHERE ep_email_key(email) = ${'x@example.test'} LIMIT 1`;
    });
    expect(plan.map((r) => r['QUERY PLAN']).join('\n')).toContain('Account_email_key_idx');
  });
});
