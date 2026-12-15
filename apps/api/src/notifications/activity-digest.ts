import { NOTIF_TYPE_TO_PREF, type NotifType } from '@encre-et-plume/shared';
import type { PrismaService } from '../prisma/prisma.service';
import type { EmailService } from '../email/email.service';
import type { QueueService } from '../queue/queue.service';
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

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const PAGE = 500;

/**
 * F-16 « résumé d'activité »: one bounded page of the weekly digest. People are paged by id among those with UNREAD
 * digest notices created in the week (read in the app = already seen: never e-mailed). Per page: the counts, the
 * accounts and the e-mail opt-outs in one query each; then one e-mail per person, keyed by the week and the person
 * (a retried page never sends twice). A category whose e-mails the person turned off gives no line; the digest
 * itself is the « Résumé d'activité hebdomadaire » opt-out (EmailService checks it again, and the processor at
 * dispatch). A full page queues the next one with its cursor, so the run never holds the queue for long.
 * ponytail: one fixed weekly rhythm for everyone (the story names no per-person frequency).
 */
export async function sendActivityDigestPage(
  prisma: Pick<PrismaService, 'notification' | 'account' | 'notificationPreference'>,
  email: Pick<EmailService, 'send'>,
  queue: Pick<QueueService, 'enqueue'>,
  job: ActivityDigestJob,
  now = new Date(),
): Promise<void> {
  const end = job.end ? new Date(job.end) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const window = { gte: new Date(end.getTime() - WEEK_MS), lt: end };
  const week = end.toISOString().slice(0, 10);

  const people = await prisma.notification.groupBy({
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
  });
  if (people.length === 0) return;
  const ids = people.map((p) => p.recipientId);

  const [counts, accounts, optOuts] = await Promise.all([
    prisma.notification.groupBy({
      by: ['recipientId', 'type'],
      where: { recipientId: { in: ids }, readAt: null, createdAt: window, type: { in: DIGEST_TYPES } },
      _count: { _all: true },
    }),
    prisma.account.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true, email: true, displayName: true } }),
    prisma.notificationPreference.findMany({ where: { accountId: { in: ids }, channel: 'email', enabled: false }, select: { accountId: true, type: true } }),
  ]);

  const off = new Set(optOuts.map((o) => `${o.accountId}:${o.type}`));
  const byPerson = new Map<string, typeof counts>();
  for (const c of counts) byPerson.set(c.recipientId, [...(byPerson.get(c.recipientId) ?? []), c]);
  for (const a of accounts) {
    if (off.has(`${a.id}:digest`)) continue;
    const lines = new Map<string, number>();
    for (const c of byPerson.get(a.id) ?? []) {
      const pref = NOTIF_TYPE_TO_PREF[c.type as NotifType];
      if (pref && off.has(`${a.id}:${pref}`)) continue;
      const label = DIGEST_LABELS[c.type as NotifType]!;
      lines.set(label, (lines.get(label) ?? 0) + c._count._all);
    }
    if (lines.size === 0) continue;
    await email.send(
      'activity_digest',
      a.email,
      { displayName: a.displayName, summary: [...lines].map(([label, n]) => `${label} : ${n}`).join('\n'), url: `${webOrigin()}/notifications` },
      { idempotencyKey: `activity-digest-${week}-${a.id}` },
    );
  }

  if (people.length === PAGE) {
    const after = ids[ids.length - 1];
    await queue.enqueue<ActivityDigestJob>('maintenance', ACTIVITY_DIGEST_JOB, { end: end.toISOString(), after }, { idempotencyKey: `activity-digest-${week}-after-${after}` });
  }
}
