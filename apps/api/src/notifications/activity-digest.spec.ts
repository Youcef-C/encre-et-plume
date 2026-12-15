import { ACTIVITY_DIGEST_JOB, DIGEST_LABELS, sendActivityDigestPage } from './activity-digest';

const END = new Date('2026-12-14T00:00:00.000Z'); // a Monday: the window is the week before it
const SINCE = new Date('2026-12-07T00:00:00.000Z');

function make(opts: { page?: { recipientId: string }[]; counts?: { recipientId: string; type: string; n: number }[]; optOuts?: { accountId: string; type: string }[] } = {}) {
  const page = opts.page ?? [{ recipientId: 'acc-a' }, { recipientId: 'acc-b' }];
  const counts = opts.counts ?? [
    { recipientId: 'acc-a', type: 'message', n: 3 },
    { recipientId: 'acc-a', type: 'contract', n: 1 },
    { recipientId: 'acc-a', type: 'contract_reply', n: 2 },
    { recipientId: 'acc-b', type: 'like', n: 5 },
  ];
  const prisma = {
    notification: {
      groupBy: jest
        .fn()
        .mockResolvedValueOnce(page)
        .mockResolvedValueOnce(counts.map((c) => ({ recipientId: c.recipientId, type: c.type, _count: { _all: c.n } }))),
    },
    account: {
      findMany: jest.fn().mockResolvedValue(page.map((p) => ({ id: p.recipientId, email: `${p.recipientId}@test.com`, displayName: `Nom ${p.recipientId}` }))),
    },
    notificationPreference: { findMany: jest.fn().mockResolvedValue(opts.optOuts ?? []) },
  };
  const email = { send: jest.fn().mockResolvedValue(undefined) };
  const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
  return { prisma, email, queue, run: (job = {}) => sendActivityDigestPage(prisma as never, email as never, queue as never, job, new Date('2026-12-14T07:00:00.000Z')) };
}

describe('F-16 weekly activity digest', () => {
  it('summarises, per person, the UNREAD notices of the week that have no e-mail of their own (dedup with in-app and with the other e-mails)', async () => {
    const { prisma, run } = make();
    await run();
    const where = prisma.notification.groupBy.mock.calls[0][0].where;
    expect(where).toMatchObject({ readAt: null, createdAt: { gte: SINCE, lt: END }, recipient: { deletedAt: null, bannedAt: null } });
    // Never a type that is e-mailed on its own (new chapter, applications, support, money, moderation, account).
    for (const t of ['release', 'application', 'application_accepted', 'application_rejected', 'invitation', 'support', 'donation', 'payout', 'sanction', 'moderation', 'system', 'report']) {
      expect(where.type.in).not.toContain(t);
    }
    expect(where.type.in).toEqual(expect.arrayContaining(['message', 'comment', 'like', 'contract']));
  });

  it('one bounded page, ordered by person: the counts and the accounts in one query each (no N+1)', async () => {
    const { prisma, run } = make();
    await run();
    expect(prisma.notification.groupBy.mock.calls[0][0]).toMatchObject({ by: ['recipientId'], orderBy: { recipientId: 'asc' }, take: 500 });
    expect(prisma.notification.groupBy.mock.calls[1][0]).toMatchObject({ by: ['recipientId', 'type'], where: { recipientId: { in: ['acc-a', 'acc-b'] } } });
    expect(prisma.account.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.notificationPreference.findMany).toHaveBeenCalledTimes(1);
  });

  it('sends activity_digest: one line per category (same label summed), the inbox link, keyed by the week and the person', async () => {
    const { email, run } = make();
    await run();
    expect(email.send).toHaveBeenCalledWith(
      'activity_digest',
      'acc-a@test.com',
      { displayName: 'Nom acc-a', summary: 'Messages : 3\nContrats : 3', url: 'http://localhost:3000/notifications' },
      { idempotencyKey: 'activity-digest-2026-12-14-acc-a' },
    );
    expect(email.send).toHaveBeenCalledWith('activity_digest', 'acc-b@test.com', expect.objectContaining({ summary: 'Réactions : 5' }), { idempotencyKey: 'activity-digest-2026-12-14-acc-b' });
  });

  it('honours the opt-outs: no digest for who turned it off, and no line for a category whose e-mails are off', async () => {
    const { email, run } = make({ optOuts: [{ accountId: 'acc-b', type: 'digest' }, { accountId: 'acc-a', type: 'messages' }] });
    await run();
    expect(email.send).toHaveBeenCalledTimes(1);
    expect(email.send).toHaveBeenCalledWith('activity_digest', 'acc-a@test.com', expect.objectContaining({ summary: 'Contrats : 3' }), expect.anything());
  });

  it('a person left with nothing to say gets no e-mail', async () => {
    const { email, run } = make({ page: [{ recipientId: 'acc-a' }], counts: [{ recipientId: 'acc-a', type: 'message', n: 2 }], optOuts: [{ accountId: 'acc-a', type: 'messages' }] });
    await run();
    expect(email.send).not.toHaveBeenCalled();
  });

  it('a full page queues the next one (same week, after the last person), idempotent; a short page ends the run', async () => {
    const full = Array.from({ length: 500 }, (_, i) => ({ recipientId: `acc-${String(i).padStart(3, '0')}` }));
    const { queue, run } = make({ page: full, counts: [] });
    await run();
    expect(queue.enqueue).toHaveBeenCalledWith(
      'maintenance',
      ACTIVITY_DIGEST_JOB,
      { end: END.toISOString(), after: 'acc-499' },
      { idempotencyKey: 'activity-digest-2026-12-14-after-acc-499' },
    );
    const short = make();
    await short.run();
    expect(short.queue.enqueue).not.toHaveBeenCalled();
  });

  it('a continuation resumes after its cursor, inside the SAME week window', async () => {
    const { prisma, run } = make();
    await run({ end: END.toISOString(), after: 'acc-499' });
    expect(prisma.notification.groupBy.mock.calls[0][0].where).toMatchObject({ recipientId: { gt: 'acc-499' }, createdAt: { gte: SINCE, lt: END } });
  });

  it('an empty week sends nothing and queues nothing', async () => {
    const { email, queue, prisma, run } = make({ page: [] });
    await run();
    expect(prisma.account.findMany).not.toHaveBeenCalled();
    expect(email.send).not.toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('every label is French copy without a point médian, an em dash or « · »', () => {
    for (const label of Object.values(DIGEST_LABELS)) expect(label).not.toMatch(/[—·]/);
  });
});
