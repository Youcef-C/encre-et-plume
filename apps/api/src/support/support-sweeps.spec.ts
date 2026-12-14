import { SUPPORT_ANON_RETENTION_MONTHS } from '@encre-et-plume/shared';
import { purgeAnonymousTickets, resendPendingReplies } from './support-sweeps';

const now = new Date('2027-03-15T03:00:00Z');

describe('AD-14 sweeps', () => {
  it('re-enqueues replies still pending after 10 minutes with the same key, and marks them sent', async () => {
    const prisma: any = {
      supportTicketEvent: {
        findMany: jest.fn().mockResolvedValue([{ id: 'ev1', body: 'Merci', ticket: { name: 'Yuki', email: 'y@example.com', message: 'm' } }]),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
    expect(await resendPendingReplies(prisma, queue, now)).toBe(1);
    const where = prisma.supportTicketEvent.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ kind: 'reply', detail: { path: ['delivery'], equals: 'pending' } });
    expect(where.createdAt.lt.getTime()).toBe(now.getTime() - 10 * 60_000);
    expect(queue.enqueue).toHaveBeenCalledWith('email', 'support_reply', { to: 'y@example.com', template: 'support_reply', params: { name: 'Yuki', reply: 'Merci', original: 'm' } }, { idempotencyKey: 'support-reply-ev1' });
    expect(prisma.supportTicketEvent.update).toHaveBeenCalledWith({ where: { id: 'ev1' }, data: { detail: { delivery: 'sent' } } });
  });

  it('deletes resolved tickets of visitors (no account) after the retention window, never account tickets or open ones', async () => {
    const prisma: any = { supportTicket: { findMany: jest.fn().mockResolvedValue([{ id: 't1' }]), deleteMany: jest.fn().mockResolvedValue({ count: 1 }) } };
    expect(await purgeAnonymousTickets(prisma, now)).toBe(1);
    const where = prisma.supportTicket.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ accountId: null, status: 'resolved' });
    const cut = new Date(now);
    cut.setMonth(cut.getMonth() - SUPPORT_ANON_RETENTION_MONTHS);
    expect(where.createdAt.lt.getTime()).toBe(cut.getTime());
    expect(prisma.supportTicket.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['t1'] } } });
  });
});
