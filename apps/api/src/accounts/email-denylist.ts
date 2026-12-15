import { createHmac } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';

type Env = Record<string, string | undefined>;
type Db = Pick<PrismaClient, 'bannedEmail'> | Pick<Prisma.TransactionClient, 'bannedEmail'>;

const DEV_SECRET = 'dev-email-denylist-secret';
const MIN_PROD_SECRET_LENGTH = 32;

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

const GMAIL = new Set(['gmail.com', 'googlemail.com']);

/**
 * An address's normal form: trimmed and lower-cased; for gmail.com and googlemail.com only (ruling 2026-12-15, decided
 * before any hash is stored: a stored hash cannot be re-normalised), the local part loses its dots and its +suffix and
 * the domain is gmail.com. MUST stay identical to the SQL ep_email_key() (migration 20261221040000, its assumptions in 20261221050000): the taken check
 * compares this against that function's index; a real-Postgres test checks the two agree.
 * Assumptions where the two could part: JS trim() strips every Unicode space while SQL btrim() strips ASCII spaces only
 * (an address never holds others: the DTOs' IsEmail refuses whitespace); JS toLowerCase() folds non-ASCII letters, SQL
 * lower() only under a UTF-8 LC_CTYPE, so the production database MUST use a UTF-8 ctype (en_US.UTF-8, C.UTF-8...;
 * under ctype C, « É » would not fold and a non-ASCII variant would escape the taken check).
 */
export function normaliseEmail(email: string): string {
  const n = email.trim().toLowerCase();
  const at = n.lastIndexOf('@');
  if (at < 0 || !GMAIL.has(n.slice(at + 1))) return n;
  return `${n.slice(0, at).split('+')[0].replaceAll('.', '')}@gmail.com`;
}

/** HMAC-SHA256 (hex) of the normal form, keyed with EMAIL_DENYLIST_SECRET. */
export const emailHash = (email: string, env: Env = process.env): string =>
  createHmac('sha256', emailDenylistSecret(env)).update(normaliseEmail(email)).digest('hex');

/**
 * Sign-up and e-mail change: the address is unavailable when an account (another one than `exceptAccountId`) holds it
 * in its normal form, or when it is denylisted. ONE answer for both, which the callers turn into their own « déjà
 * utilisé » 409: a ban is never told apart from a taken address (no ban oracle), whatever the case or the Gmail variant.
 * Both lookups ALWAYS run, in the same order (no timing oracle either).
 * The taken lookup is indexed on ep_email_key(email). ponytail: a check, not a constraint (existing rows may already
 * share a normal form): two sign-ups racing with variants of one address can both pass; the exact unique still holds.
 */
export async function emailUnavailable(db: Db & Pick<PrismaClient, '$queryRaw'>, email: string, exceptAccountId?: string): Promise<boolean> {
  const other = exceptAccountId ? Prisma.sql`AND id <> ${exceptAccountId}::uuid` : Prisma.empty;
  const taken = await db.$queryRaw<{ id: string }[]>`SELECT id FROM "Account" WHERE ep_email_key(email) = ${normaliseEmail(email)} ${other} LIMIT 1`;
  const banned = await db.bannedEmail.findFirst({ where: { emailHash: emailHash(email) }, select: { id: true } });
  return taken.length > 0 || banned !== null;
}

/**
 * Login, the password reset and the verification re-send (fix round 2): sign-up refuses every variant of a live address,
 * so a person who signed up as « Jean@x.fr » or « jean.dupont@gmail.com » must get in with « jean@x.fr » or
 * « jeandupont@gmail.com ». The exact address first; else the account holding its normal form when exactly ONE does
 * (with several, the exact address only: never a guess between two people). `find` reads the account by a unique key.
 */
export async function accountByEmail<T>(
  db: Pick<PrismaClient, '$queryRaw'>,
  email: string,
  find: (where: { email: string } | { id: string }) => Promise<T | null>,
): Promise<T | null> {
  const exact = await find({ email });
  if (exact) return exact;
  const rows = await db.$queryRaw<{ id: string }[]>`SELECT id FROM "Account" WHERE ep_email_key(email) = ${normaliseEmail(email)} LIMIT 2`;
  return rows.length === 1 ? find({ id: rows[0].id }) : null;
}

/** A ban (and an erasure of a banned account, for the bans older than this table) denylists the account's address. */
export async function denyEmail(db: Db, accountId: string, email: string): Promise<void> {
  await db.bannedEmail.createMany({ data: [{ accountId, emailHash: emailHash(email) }], skipDuplicates: true });
}

/** An unban, here or through a lifted appeal (AD-13), frees every address the account had denylisted. */
export async function allowEmailsOf(db: Db, accountId: string): Promise<void> {
  await db.bannedEmail.deleteMany({ where: { accountId } });
}
