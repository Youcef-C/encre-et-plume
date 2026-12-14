import { SUPPORT_ANON_RETENTION_MONTHS } from '@encre-et-plume/shared';
import type { PrismaService } from '../prisma/prisma.service';
import type { QueueService } from '../queue/queue.service';
import { SWEEP_PAGE, afterCursor, sweepPaged } from '../maintenance/sweep';
import { markReplySent } from './support-admin.service';

const PENDING_REPLY_MIN = 10;

/** AD-14: queue again the staff replies still `pending` (the enqueue failed, or the mark did). The event-id key makes it idempotent. */
export async function resendPendingReplies(prisma: PrismaService, queue: Pick<QueueService, 'enqueue'>, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - PENDING_REPLY_MIN * 60_000);
  return sweepPaged<{ id: string; body: string | null; ticket: { name: string; email: string; message: string } }>(
    (cursor) =>
      prisma.supportTicketEvent.findMany({
        where: { kind: 'reply', detail: { path: ['delivery'], equals: 'pending' }, createdAt: { lt: cutoff }, ...afterCursor(cursor) },
        take: SWEEP_PAGE,
        orderBy: { id: 'asc' },
        select: { id: true, body: true, ticket: { select: { name: true, email: true, message: true } } },
      }),
    async (rows) => {
      let sent = 0;
      for (const e of rows) {
        // The same job EmailService.send queues for the mandatory `support_reply` template.
        await queue.enqueue('email', 'support_reply', { to: e.ticket.email, template: 'support_reply', params: { name: e.ticket.name, reply: e.body ?? '', original: e.ticket.message } }, { idempotencyKey: `support-reply-${e.id}` });
        await markReplySent(prisma, e.id);
        sent += 1;
      }
      return sent;
    },
  );
}

/** RGPD retention: resolved tickets from visitors (no account to erase) go after SUPPORT_ANON_RETENTION_MONTHS. */
export async function purgeAnonymousTickets(prisma: PrismaService, now = new Date()): Promise<number> {
  const cutoff = new Date(now);
  cutoff.setMonth(cutoff.getMonth() - SUPPORT_ANON_RETENTION_MONTHS);
  return sweepPaged<{ id: string }>(
    (cursor) =>
      prisma.supportTicket.findMany({ where: { accountId: null, status: 'resolved', createdAt: { lt: cutoff }, ...afterCursor(cursor) }, take: SWEEP_PAGE, orderBy: { id: 'asc' }, select: { id: true } }),
    async (rows) => (await prisma.supportTicket.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } })).count, // events cascade
  );
}
