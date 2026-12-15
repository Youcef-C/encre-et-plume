import { ACTIVITY_DIGEST_JOB, DIGEST_LABELS, FOLD_LABELS, digestWeekEnd, foldIntoDigest, sendActivityDigestPage } from './activity-digest';

const END = new Date('2026-12-14T00:00:00.000Z'); // a Monday: the window is the week before it
const SINCE = new Date('2026-12-07T00:00:00.000Z');

function make(opts: { page?: { recipientId: string }[]; counts?: { recipientId: string; type: string; n: number }[]; optOuts?: { accountId: string; type: string }[]; folded?: Record<string, Record<string, string>> } = {}) {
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
      findMany: jest.fn(({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(where.id.in.map((id) => ({ id, email: `${id}@test.com`, displayName: `Nom ${id}` }))),
      ),
    },
    notificationPreference: { findMany: jest.fn().mockResolvedValue(opts.optOuts ?? []) },
  };
  const email = { send: jest.fn().mockResolvedValue(undefined) };
  const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
  const folded = opts.folded ?? {};
  const redis = {
    zrangeByLexAfter: jest.fn((_k: string, after: string | null, n: number) => Promise.resolve(Object.keys(folded).sort().filter((id) => !after || id > after).slice(0, n))),
    hgetall: jest.fn((k: string) => Promise.resolve(folded[k.split(':').pop()!] ?? {})),
  };
  return { prisma, email, queue, redis, run: (job = {}) => sendActivityDigestPage(prisma as never, email as never, queue as never, redis as never, job, new Date('2026-12-14T07:00:00.000Z')) };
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
    expect(prisma.account.findMany.mock.calls[0][0].where).toMatchObject({ deletedAt: null, bannedAt: null });
    expect(prisma.notificationPreference.findMany).toHaveBeenCalledTimes(1);
  });

  it('sends activity_digest: one line per category (same label summed), the inbox link, keyed by the week and the person', async () => {
    const { email, run } = make();
    await run();
    expect(email.send).toHaveBeenCalledWith(
      'activity_digest',
      'acc-a@test.com',
      { displayName: 'Nom acc-a', summary: 'Messages : 3\nContrats : 3', url: 'http://localhost:3000/notifications' },
      { idempotencyKey: 'activity-digest-2026-12-14-acc-a', accountId: 'acc-a' },
    );
    expect(email.send).toHaveBeenCalledWith('activity_digest', 'acc-b@test.com', expect.objectContaining({ summary: 'Réactions : 5' }), { idempotencyKey: 'activity-digest-2026-12-14-acc-b', accountId: 'acc-b' });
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
    for (const label of [...Object.values(DIGEST_LABELS), ...Object.values(FOLD_LABELS)]) expect(label).not.toMatch(/[—·]/);
  });

  describe('the e-mails the daily cap held back fold into this digest', () => {
    it('foldIntoDigest answers whether BOTH writes landed (the caller sends the e-mail otherwise)', async () => {
      const ok = { zaddLex: jest.fn().mockResolvedValue(true), hincrby: jest.fn().mockResolvedValue(3), expire: jest.fn() };
      await expect(foldIntoDigest(ok as never, 'acc-z', 'new_chapter')).resolves.toBe(true);
      await expect(foldIntoDigest({ ...ok, hincrby: jest.fn().mockResolvedValue(0) } as never, 'acc-z', 'new_chapter')).resolves.toBe(false);
      await expect(foldIntoDigest({ ...ok, zaddLex: jest.fn().mockResolvedValue(false) } as never, 'acc-z', 'new_chapter')).resolves.toBe(false);
    });

    it('foldIntoDigest: the person in the week set (lexicographic, for paging), the count per template, both expiring', async () => {
      const redis = { zaddLex: jest.fn().mockResolvedValue(true), hincrby: jest.fn().mockResolvedValue(1), expire: jest.fn() };
      await foldIntoDigest(redis as never, 'acc-z', 'new_chapter', new Date('2026-12-09T15:00:00Z'));
      expect(redis.zaddLex).toHaveBeenCalledWith('digest-fold:2026-12-14', 'acc-z');
      expect(redis.hincrby).toHaveBeenCalledWith('digest-fold:2026-12-14:acc-z', 'new_chapter', 1);
      expect(redis.expire).toHaveBeenCalledWith('digest-fold:2026-12-14', 15 * 24 * 3600);
      expect(redis.expire).toHaveBeenCalledWith('digest-fold:2026-12-14:acc-z', 15 * 24 * 3600);
    });

    it('digestWeekEnd: the Monday 00:00 UTC that closes the week of a moment (a Monday belongs to the NEXT digest)', () => {
      expect(digestWeekEnd(new Date('2026-12-13T23:59:00Z')).toISOString()).toBe(END.toISOString()); // Sunday
      expect(digestWeekEnd(new Date('2026-12-14T00:00:00Z')).toISOString()).toBe('2026-12-21T00:00:00.000Z'); // Monday
      expect(digestWeekEnd(new Date('2026-12-08T10:00:00Z')).toISOString()).toBe(END.toISOString()); // Tuesday
    });

    it('a person with folded e-mails and no unread notice still gets the digest, one line per folded template', async () => {
      const { email, run } = make({ page: [], counts: [], folded: { 'acc-f': { new_chapter: '4', support_received: '2' } } });
      await run();
      expect(email.send).toHaveBeenCalledWith(
        'activity_digest',
        'acc-f@test.com',
        expect.objectContaining({ summary: 'Nouveaux chapitres : 4\nSoutiens et dons : 2' }),
        { idempotencyKey: 'activity-digest-2026-12-14-acc-f', accountId: 'acc-f' },
      );
    });

    it('folded lines join the notice lines of the same person; a category whose e-mails are off gives no folded line', async () => {
      const { email, run, redis } = make({ folded: { 'acc-a': { new_chapter: '2', application_received: '1' } }, optOuts: [{ accountId: 'acc-a', type: 'applications' }] });
      await run();
      expect(redis.zrangeByLexAfter).toHaveBeenCalledWith('digest-fold:2026-12-14', null, 500);
      expect(email.send).toHaveBeenCalledWith('activity_digest', 'acc-a@test.com', expect.objectContaining({ summary: 'Messages : 3\nContrats : 3\nNouveaux chapitres : 2' }), expect.anything());
    });

    it('paging merges both sources in id order: the page stops at the 500th id of the union, the next resumes after it', async () => {
      const notices = Array.from({ length: 500 }, (_, i) => ({ recipientId: `acc-${String(2 * i).padStart(4, '0')}` })); // even ids
      const folded = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`acc-${String(2 * i + 1).padStart(4, '0')}`, { new_chapter: '1' }])); // odd ids
      const { prisma, queue, run } = make({ page: notices, counts: [], folded });
      await run();
      const ids = prisma.account.findMany.mock.calls[0][0].where.id.in as string[];
      expect(ids).toHaveLength(500);
      expect(ids[0]).toBe('acc-0000');
      expect(ids[499]).toBe('acc-0499');
      expect(queue.enqueue).toHaveBeenCalledWith('maintenance', ACTIVITY_DIGEST_JOB, { end: END.toISOString(), after: 'acc-0499' }, expect.anything());
    });
  });
});
