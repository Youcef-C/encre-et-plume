import { BadRequestException } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';

type Env = Record<string, string | undefined>;
type Db = Pick<PrismaClient, 'bannedEmail'> | Pick<Prisma.TransactionClient, 'bannedEmail'>;

const DEV_SECRET = 'dev-email-denylist-secret';
const MIN_PROD_SECRET_LENGTH = 32;

/** What sign-up and an e-mail change answer for a denylisted address: never the reason (a ban is not disclosed). */
export const EMAIL_REFUSED_MESSAGE = 'Cette adresse ne peut pas être utilisée.';

/**
 * The key of the banned e-mails' hashes (owner, 2026-12-15). A plain hash of an address is reversed by hashing
 * candidate addresses, so production refuses to boot without a strong one (AccountsModule checks it, API and worker).
 */
export function emailDenylistSecret(env: Env = process.env): string {
  const value = env['EMAIL_DENYLIST_SECRET'];
  if (env['NODE_ENV'] === 'production' && (!value || value.length < MIN_PROD_SECRET_LENGTH)) {
    throw new Error(`EMAIL_DENYLIST_SECRET must be set to a strong value (${MIN_PROD_SECRET_LENGTH}+ characters) in production`);
  }
  return value || DEV_SECRET;
}

/**
 * HMAC-SHA256 (hex) of the trimmed, lower-cased address. ponytail: no provider-specific folding (Gmail dots, +tags):
 * the owner's rule is « the same e-mail »; a new address is free to get anyway.
 */
export const emailHash = (email: string, env: Env = process.env): string =>
  createHmac('sha256', emailDenylistSecret(env)).update(email.trim().toLowerCase()).digest('hex');

/** Sign-up and e-mail change: a denylisted address is refused with the generic message (400). */
export async function assertEmailAllowed(db: Db, email: string): Promise<void> {
  const hit = await db.bannedEmail.findFirst({ where: { emailHash: emailHash(email) }, select: { id: true } });
  if (hit) throw new BadRequestException({ statusCode: 400, message: EMAIL_REFUSED_MESSAGE, error: 'EMAIL_REFUSED' });
}

/** A ban (and an erasure of a banned account, for the bans older than this table) denylists the account's address. */
export async function denyEmail(db: Db, accountId: string, email: string): Promise<void> {
  await db.bannedEmail.createMany({ data: [{ accountId, emailHash: emailHash(email) }], skipDuplicates: true });
}

/** An unban, here or through a lifted appeal (AD-13), frees every address the account had denylisted. */
export async function allowEmailsOf(db: Db, accountId: string): Promise<void> {
  await db.bannedEmail.deleteMany({ where: { accountId } });
}
