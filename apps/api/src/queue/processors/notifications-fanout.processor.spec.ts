import { NotificationsFanoutProcessor } from './notifications-fanout.processor';

describe('NotificationsFanoutProcessor contest-results (PE-6)', () => {
  const setup = (resultsPublishedAt: Date | null) => {
    const prisma = {
      contest: { findUnique: jest.fn().mockResolvedValue({ title: 'Prix', resultsPublishedAt }) },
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
