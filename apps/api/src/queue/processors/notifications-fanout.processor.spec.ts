import { NotificationsFanoutProcessor } from './notifications-fanout.processor';

describe('NotificationsFanoutProcessor contest-results (PE-6)', () => {
  const setup = (resultsPublishedAt: Date | null, resultsAnnouncedAt: Date | null = null) => {
    const prisma = {
      contest: { findUnique: jest.fn().mockResolvedValue({ title: 'Prix', resultsPublishedAt, resultsAnnouncedAt }), updateMany: jest.fn() },
      notification: { findFirst: jest.fn().mockResolvedValue(null) },
      contestEntry: { findMany: jest.fn().mockResolvedValue([{ id: 'e1', participantId: 'p1' }, { id: 'e2', participantId: 'p2' }]) },
    };
    const queues = { enqueue: jest.fn() };
    const notifications = { create: jest.fn() };
    return { prisma, queues, notifications, p: new NotificationsFanoutProcessor(notifications as never, prisma as never, queues as never) };
  };

  it('expands into one idempotent job per accepted entrant', async () => {
    const { p, queues } = setup(new Date());
    await p.process({ contestId: 'c1' }, { name: 'contest-results' } as never);
    expect(queues.enqueue).toHaveBeenCalledTimes(2);
    expect(queues.enqueue.mock.calls.map((c) => c[3].idempotencyKey)).toEqual(['contest-results-e1-first', 'contest-results-e2-first']);
  });

  it('marks the results announced only after every entrant was queued (a crash midway means a re-run, not a loss)', async () => {
    const { p, queues, prisma } = setup(new Date());
    queues.enqueue.mockRejectedValueOnce(new Error('redis down'));
    await expect(p.process({ contestId: 'c1' }, { name: 'contest-results' } as never)).rejects.toThrow('redis down');
    expect(prisma.contest.updateMany).not.toHaveBeenCalled();
    queues.enqueue.mockResolvedValue(undefined);
    await p.process({ contestId: 'c1' }, { name: 'contest-results' } as never);
    expect(prisma.contest.updateMany).toHaveBeenCalledWith({ where: { id: 'c1', resultsAnnouncedAt: null }, data: { resultsAnnouncedAt: expect.any(Date) } });
  });

  it('AD-9: a closed contest tells each accepted entrant once, then marks the closure announced', async () => {
    const { p, queues, prisma } = setup(null);
    await p.process({ contestId: 'c1' }, { name: 'contest-closed' } as never);
    expect(queues.enqueue.mock.calls.map((c) => [c[1], c[2].recipientId, c[3].idempotencyKey])).toEqual([
      ['contest-result', 'p1', 'contest-closed-e1-first'], ['contest-result', 'p2', 'contest-closed-e2-first'],
    ]);
    expect(queues.enqueue.mock.calls[0][2].message).toContain('clôturé');
    expect(prisma.contest.updateMany).toHaveBeenCalledWith({ where: { id: 'c1', closedAnnouncedAt: null }, data: { closedAnnouncedAt: expect.any(Date) } });
  });

  it('does nothing once announced', async () => {
    const { p, queues } = setup(new Date(), new Date());
    await p.process({ contestId: 'c1' }, { name: 'contest-results' } as never);
    expect(queues.enqueue).not.toHaveBeenCalled();
  });

  it('sends nothing when the publishing transaction never committed', async () => {
    const { p, queues } = setup(null);
    await p.process({ contestId: 'c1' }, { name: 'contest-results' } as never);
    expect(queues.enqueue).not.toHaveBeenCalled();
  });

  it('still delivers a single notification for any other job', async () => {
    const { p, notifications } = setup(null);
    await p.process({ recipientId: 'p1', type: 'contest' } as never, { name: 'contest' } as never);
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'p1' }));
  });

  it('a sweep window re-queues entrants under fresh ids, and a notice already delivered is not sent twice', async () => {
    const { p, queues, notifications, prisma } = setup(new Date());
    await p.process({ contestId: 'c1', bucket: 7 }, { name: 'contest-results' } as never);
    expect(queues.enqueue.mock.calls.map((c) => c[3].idempotencyKey)).toEqual(['contest-results-e1-7', 'contest-results-e2-7']);
    expect(queues.enqueue.mock.calls[0][1]).toBe('contest-result');
    const data = queues.enqueue.mock.calls[0][2];
    prisma.notification.findFirst.mockResolvedValueOnce({ id: 'n1' }); // its first-run job completed and was removed
    await p.process(data, { name: 'contest-result' } as never);
    expect(notifications.create).not.toHaveBeenCalled();
    await p.process(data, { name: 'contest-result' } as never);
    expect(notifications.create).toHaveBeenCalledTimes(1);
  });
});

describe('NotificationsFanoutProcessor goal-reached (MR-2)', () => {
  const AT = '2026-12-15T10:00:00.000Z';
  const setup = (goal: Record<string, unknown> | null) => {
    const prisma = {
      fundingGoal: { findUnique: jest.fn().mockResolvedValue(goal) },
      work: { findFirst: jest.fn().mockResolvedValue({ slug: 'lames', title: 'Lames de Brume', audienceRating: 'Tous publics', project: { ownerId: 'owner' } }) },
      account: { findFirst: jest.fn().mockResolvedValue({ displayName: 'Yuki Moreau', profileSlug: 'yuki' }) },
      subscription: { findMany: jest.fn().mockResolvedValueOnce([{ id: 's1', supporterId: 'fan1' }, { id: 's2', supporterId: 'fan2' }]).mockResolvedValue([]) },
    };
    const queues = { enqueue: jest.fn().mockResolvedValue(undefined) };
    return { prisma, queues, p: new NotificationsFanoutProcessor({ create: jest.fn() } as never, prisma as never, queues as never) };
  };

  it('tells the owner and each current supporter, one idempotent job each', async () => {
    const { p, queues, prisma } = setup({ title: 'Impression', workId: 'work-1', accountId: null, reachedAt: new Date(AT) });
    await p.process({ goalId: 'g1', reachedAt: AT } as never, { name: 'goal-reached' } as never);
    expect(queues.enqueue.mock.calls.map((c) => [c[2].recipientId, c[2].type, c[3].idempotencyKey])).toEqual([
      ['owner', 'support', `goal-reached-g1-${Date.parse(AT)}-owner`],
      ['fan1', 'support', `goal-reached-g1-${Date.parse(AT)}-fan1`],
      ['fan2', 'support', `goal-reached-g1-${Date.parse(AT)}-fan2`],
    ]);
    expect(queues.enqueue.mock.calls[0][2].message).toBe('Objectif atteint pour « Lames de Brume » : « Impression ».');
    expect(queues.enqueue.mock.calls[1][2].message).toBe('« Lames de Brume » a atteint son objectif « Impression » grâce à vos soutiens.');
    // Only live, still-paying supporters of this scope.
    expect(prisma.subscription.findMany.mock.calls[0][0].where).toMatchObject({ scope: 'project', scopeId: 'work-1', status: 'active', supporter: { deletedAt: null } });
  });

  it('a goal deleted, or re-armed by a new target since, is not announced', async () => {
    const gone = setup(null);
    await gone.p.process({ goalId: 'g1', reachedAt: AT } as never, { name: 'goal-reached' } as never);
    const rearmed = setup({ title: 'Impression', workId: null, accountId: 'owner', reachedAt: null });
    await rearmed.p.process({ goalId: 'g1', reachedAt: AT } as never, { name: 'goal-reached' } as never);
    expect(gone.queues.enqueue).not.toHaveBeenCalled();
    expect(rearmed.queues.enqueue).not.toHaveBeenCalled();
  });
});
