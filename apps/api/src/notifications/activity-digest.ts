import { EMAIL_TEMPLATES, NOTIF_TYPE_TO_PREF, type EmailTemplateKey, type NotifType } from '@encre-et-plume/shared';
import type { PrismaService } from '../prisma/prisma.service';
import type { EmailService } from '../email/email.service';
import type { QueueService } from '../queue/queue.service';
import type { RedisService } from '../redis/redis.service';
import { webOrigin } from '../payments/payment-provider';

/** F-16: the weekly digest's job name on the `maintenance` queue (the Monday cron, then one job per next page). */
export const ACTIVITY_DIGEST_JOB = 'activity-digest';

/** `end`: the week's exclusive end, fixed by the first page so every page of a run reads the same window; `after`: the last person done. */
export interface ActivityDigestJob {
  end?: string;
  after?: string;
}

/**
 * What the digest summarises: engagement notices with NO e-mail of their own (a new chapter, an application, a support
 * and every money, moderation or account notice are e-mailed when they happen, so they are never e-mailed twice).
 * One label per type; types sharing a label are summed on one line.
 */
export const DIGEST_LABELS: Partial<Record<NotifType, string>> = {
  message: 'Messages',
  comment: 'Commentaires',
  review: 'Avis sur vos œuvres',
  like: 'Réactions',
  mention: 'Mentions',
  connection_request: 'Demandes de connexion',
  connection_accepted: 'Connexions acceptées',
  project_activity: 'Activité de vos projets',
  group_removed: 'Activité de vos projets',
  contest: 'Concours',
  contest_jury: 'Concours',
  contract: 'Contrats',
  contract_reply: 'Contrats',
  article_review: 'Articles',
};
const DIGEST_TYPES = Object.keys(DIGEST_LABELS) as NotifType[];

/** The opt-out e-mails the daily cap (EMAIL_DAILY_CAP) can hold back: each folds into the digest under its label. */
export const FOLD_LABELS: Partial<Record<EmailTemplateKey, string>> = {
  new_chapter: 'Nouveaux chapitres',
  application_received: 'Candidatures reçues',
  invitation_received: 'Propositions de collaboration',
  application_answered: 'Réponses à vos candidatures',
  support_received: 'Soutiens et dons',
};

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const PAGE = 500;
/** A fold outlives its digest by a week (a late or retried run still finds it), then expires by itself. */
const FOLD_TTL_S = 15 * 24 * 3600;

/** The Monday 00:00 UTC that closes the digest week of `t` (a moment ON a Monday belongs to the next digest). */
export function digestWeekEnd(t: Date): Date {
  const day = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()));
  return new Date(day.getTime() + ((8 - day.getUTCDay()) % 7 || 7) * DAY_MS);
}
const weekKey = (end: Date) => end.toISOString().slice(0, 10);
const foldSet = (week: string) => `digest-fold:${week}`;

/**
 * F-16 flood cap: an opt-out e-mail held back by the daily cap is not lost, it is counted for the person's next digest
 * (a lexicographic set of the week's people, for paging, and a count per template). Redis, expiring by itself.
 * True only when both writes landed: on false (Redis answered fail-open) the caller sends the e-mail instead.
 */
export async function foldIntoDigest(
  redis: Pick<RedisService, 'zaddLex' | 'hincrby' | 'expire'>,
  accountId: string,
  template: EmailTemplateKey,
  now = new Date(),
): Promise<boolean> {
  const set = foldSet(weekKey(digestWeekEnd(now)));
  const listed = await redis.zaddLex(set, accountId);
  const counted = await redis.hincrby(`${set}:${accountId}`, template, 1);
  await redis.expire(set, FOLD_TTL_S);
  await redis.expire(`${set}:${accountId}`, FOLD_TTL_S);
  return listed && counted > 0;
}

/**
 * F-16 « résumé d'activité »: one bounded page of the weekly digest. Two sources, both paged by person id: the people
 * with UNREAD digest notices created in the week (read in the app = already seen: never e-mailed), and the people
 * whose opt-out e-mails the daily cap folded into this week. The page is the first PAGE ids of their union (each
 * source fetched PAGE ids past the cursor, so none is skipped). Per page: the counts, the accounts and the e-mail
 * opt-outs in one query each, one Redis read per folded person; then one e-mail per person, keyed by the week and
 * the person (a retried page never sends twice; the processor's send ledger backs that). A category whose e-mails
 * the person turned off gives no line; the digest itself is the « Résumé d'activité hebdomadaire » opt-out. A full
 * page queues the next one with its cursor, so the run never holds the queue for long.
 * ponytail: one fixed weekly rhythm for everyone (the story names no per-person frequency).
 */
export async function sendActivityDigestPage(
  prisma: Pick<PrismaService, 'notification' | 'account' | 'notificationPreference'>,
  email: Pick<EmailService, 'send'>,
  queue: Pick<QueueService, 'enqueue'>,
  redis: Pick<RedisService, 'zrangeByLexAfter' | 'hgetall'>,
  job: ActivityDigestJob,
  now = new Date(),
): Promise<void> {
  const end = job.end ? new Date(job.end) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const window = { gte: new Date(end.getTime() - WEEK_MS), lt: end };
  const week = weekKey(end);

  const [noticed, folded] = await Promise.all([
    prisma.notification.groupBy({
      by: ['recipientId'],
      where: {
        readAt: null,
        createdAt: window,
        type: { in: DIGEST_TYPES },
        recipient: { deletedAt: null, bannedAt: null },
        ...(job.after ? { recipientId: { gt: job.after } } : {}),
      },
      orderBy: { recipientId: 'asc' },
      take: PAGE,
    }),
    redis.zrangeByLexAfter(foldSet(week), job.after ?? null, PAGE),
  ]);
  const union = [...new Set([...noticed.map((p) => p.recipientId), ...folded])].sort();
  if (union.length === 0) return;
  const ids = union.slice(0, PAGE);
  const more = noticed.length === PAGE || folded.length === PAGE || union.length > PAGE;
  const foldedIds = new Set(folded);

  const [counts, accounts, optOuts, folds] = await Promise.all([
    prisma.notification.groupBy({
      by: ['recipientId', 'type'],
      where: { recipientId: { in: ids }, readAt: null, createdAt: window, type: { in: DIGEST_TYPES } },
      _count: { _all: true },
    }),
    prisma.account.findMany({ where: { id: { in: ids }, deletedAt: null, bannedAt: null }, select: { id: true, email: true, displayName: true } }),
    prisma.notificationPreference.findMany({ where: { accountId: { in: ids }, channel: 'email', enabled: false }, select: { accountId: true, type: true } }),
    Promise.all(ids.filter((id) => foldedIds.has(id)).map(async (id) => [id, await redis.hgetall(`${foldSet(week)}:${id}`)] as const)),
  ]);

  const off = new Set(optOuts.map((o) => `${o.accountId}:${o.type}`));
  const byPerson = new Map<string, typeof counts>();
  for (const c of counts) byPerson.set(c.recipientId, [...(byPerson.get(c.recipientId) ?? []), c]);
  const foldsOf = new Map(folds);
  for (const a of accounts) {
    if (off.has(`${a.id}:digest`)) continue;
    const lines = new Map<string, number>();
    for (const c of byPerson.get(a.id) ?? []) {
      const pref = NOTIF_TYPE_TO_PREF[c.type as NotifType];
      if (pref && off.has(`${a.id}:${pref}`)) continue;
      const label = DIGEST_LABELS[c.type as NotifType]!;
      lines.set(label, (lines.get(label) ?? 0) + c._count._all);
    }
    for (const [template, n] of Object.entries(foldsOf.get(a.id) ?? {})) {
      const entry = EMAIL_TEMPLATES[template as EmailTemplateKey];
      const label = FOLD_LABELS[template as EmailTemplateKey];
      if (!label || !entry || entry.mandatory || off.has(`${a.id}:${entry.pref}`) || !(Number(n) > 0)) continue;
      lines.set(label, (lines.get(label) ?? 0) + Number(n));
    }
    if (lines.size === 0) continue;
    await email.send(
      'activity_digest',
      a.email,
      { displayName: a.displayName, summary: [...lines].map(([label, n]) => `${label} : ${n}`).join('\n'), url: `${webOrigin()}/notifications` },
      { idempotencyKey: `activity-digest-${week}-${a.id}`, accountId: a.id },
    );
  }

  if (more) {
    const after = ids[ids.length - 1];
    await queue.enqueue<ActivityDigestJob>('maintenance', ACTIVITY_DIGEST_JOB, { end: end.toISOString(), after }, { idempotencyKey: `activity-digest-${week}-after-${after}` });
  }
}
