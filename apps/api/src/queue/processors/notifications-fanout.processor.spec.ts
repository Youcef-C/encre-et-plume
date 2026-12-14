import { NotificationsFanoutProcessor } from './notifications-fanout.processor';

describe('NotificationsFanoutProcessor contest-results (PE-6)', () => {
  const setup = (resultsPublishedAt: Date | null, resultsAnnouncedAt: Date | null = null) => {
    const prisma = {
      contest: { findUnique: jest.fn().mockResolvedValue({ title: 'Prix', resultsPublishedAt, resultsAnnouncedAt }), updateMany: jest.fn() },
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
    expect(queues.enqueue.mock.calls.map((c) => c[3].idempotencyKey)).toEqual(['contest-results-e1', 'contest-results-e2']);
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
});
