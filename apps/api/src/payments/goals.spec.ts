import { Logger } from '@nestjs/common';
import { announceReachedGoals, GOAL_REACHED_JOB } from './goals';

/** MR-2: a goal crossing 100 % is announced once (the guarded `reachedAt` claim), never lost on a queue outage. */
describe('announceReachedGoals', () => {
  const setup = (goals: { id: string; targetCents: number }[], monthlyCents: number) => {
    const db = {
      fundingGoal: { findMany: jest.fn().mockResolvedValue(goals), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      subscription: { groupBy: jest.fn().mockResolvedValue(monthlyCents ? [{ tierId: 't', _count: { _all: 1 } }] : []) },
      supportTier: { findMany: jest.fn().mockResolvedValue([{ id: 't', priceCents: monthlyCents }]) },
    };
    const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
    return { db, queue };
  };

  it('claims each goal the scope now reaches and queues one announcement for it', async () => {
    const { db, queue } = setup([{ id: 'g1', targetCents: 30000 }, { id: 'g2', targetCents: 90000 }], 30000);
    await expect(announceReachedGoals(db as never, queue, 'project', 'work-1')).resolves.toBe(1);
    expect(db.fundingGoal.findMany.mock.calls[0][0].where).toEqual({ workId: 'work-1', reachedAt: null });
    expect(db.fundingGoal.updateMany).toHaveBeenCalledWith({ where: { id: 'g1', reachedAt: null }, data: { reachedAt: expect.any(Date) } });
    const [name, job, opts] = [queue.enqueue.mock.calls[0][1], queue.enqueue.mock.calls[0][2], queue.enqueue.mock.calls[0][3]];
    expect(queue.enqueue.mock.calls[0][0]).toBe('notifications-fanout');
    expect(name).toBe(GOAL_REACHED_JOB);
    expect(job).toEqual({ goalId: 'g1', reachedAt: expect.any(String) });
    expect(opts.idempotencyKey).toBe(`goal-reached-g1-${new Date(job.reachedAt).getTime()}`);
  });

  it('ONCE: a concurrent or redelivered event that lost the claim announces nothing; no open goal costs no sum', async () => {
    const { db, queue } = setup([{ id: 'g1', targetCents: 100 }], 30000);
    db.fundingGoal.updateMany.mockResolvedValue({ count: 0 });
    await expect(announceReachedGoals(db as never, queue, 'profile', 'acc-1')).resolves.toBe(0);
    expect(queue.enqueue).not.toHaveBeenCalled();
    const none = setup([], 30000);
    await announceReachedGoals(none.db as never, none.queue, 'profile', 'acc-1');
    expect(none.db.subscription.groupBy).not.toHaveBeenCalled();
  });

  it('a queue outage releases the claim, so the next event announces it (never lost), and says so in the log', async () => {
    const { db, queue } = setup([{ id: 'g1', targetCents: 100 }], 30000);
    queue.enqueue.mockRejectedValue(new Error('redis down'));
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await expect(announceReachedGoals(db as never, queue, 'project', 'work-1')).resolves.toBe(0);
    const at = db.fundingGoal.updateMany.mock.calls[0][0].data.reachedAt;
    expect(db.fundingGoal.updateMany).toHaveBeenLastCalledWith({ where: { id: 'g1', reachedAt: at }, data: { reachedAt: null } });
    expect(warn).toHaveBeenCalledWith('goal-reached enqueue failed for goal g1: claim released, the next event retries'); // ids only
    warn.mockRestore();
  });
});
