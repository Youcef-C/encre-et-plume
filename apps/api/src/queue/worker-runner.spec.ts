import type { Job } from 'bullmq';
import { WorkerRunner } from './worker-runner';

describe('WorkerRunner.onFailed', () => {
  const setup = () => {
    const queue = { enqueue: jest.fn().mockResolvedValue(undefined), deadLetterName: 'dead-letter' };
    const metrics = { onJobFailed: jest.fn(), onDeadLetter: jest.fn() };
    const processor = { queue: 'project-jobs' as const, process: jest.fn(), onDeadLetter: jest.fn().mockResolvedValue(undefined) };
    return { runner: new WorkerRunner([processor], queue as never, metrics as never), queue, processor };
  };
  const job = (attemptsMade: number) => ({ id: 'j', name: 'run', data: { jobId: 'job-1' }, attemptsMade, opts: { attempts: 3 } }) as unknown as Job;

  it('a failed attempt with retries left neither dead-letters nor tells the processor', () => {
    const { runner, queue, processor } = setup();
    runner.onFailed(processor, job(1), new Error('x'));
    expect(queue.enqueue).not.toHaveBeenCalled();
    expect(processor.onDeadLetter).not.toHaveBeenCalled();
  });

  it('the last attempt dead-letters the job AND tells its processor (it fails its own record)', () => {
    const { runner, queue, processor } = setup();
    const err = new Error('stalled');
    runner.onFailed(processor, job(3), err);
    expect(queue.enqueue).toHaveBeenCalledWith('dead-letter', 'run', expect.objectContaining({ queue: 'project-jobs' }), {});
    expect(processor.onDeadLetter).toHaveBeenCalledWith({ jobId: 'job-1' }, err);
  });
});
