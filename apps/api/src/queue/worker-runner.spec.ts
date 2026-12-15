import { Worker } from 'bullmq';
import { WorkerRunner } from './worker-runner';
import type { JobProcessor } from './job-processor';

jest.mock('bullmq', () => ({ Worker: jest.fn().mockImplementation(() => ({ on: jest.fn(), close: jest.fn() })) }));

describe('WorkerRunner — per-queue worker options (F-16 stalls)', () => {
  it("passes a processor's own lockDuration / maxStalledCount to its BullMQ Worker; the others keep BullMQ's defaults", () => {
    const email = { queue: 'email', workerOptions: { lockDuration: 60_000, maxStalledCount: 3 }, process: jest.fn() } as unknown as JobProcessor;
    const plain = { queue: 'trending', process: jest.fn() } as unknown as JobProcessor;
    new WorkerRunner([email, plain], {} as never, {} as never).run();

    const opts = (Worker as unknown as jest.Mock).mock.calls.map((c) => [c[0], c[2]]);
    expect(opts[0]).toEqual(['email', expect.objectContaining({ lockDuration: 60_000, maxStalledCount: 3, concurrency: 5 })]);
    expect(opts[1][1]).not.toHaveProperty('lockDuration');
    expect(opts[1][1]).not.toHaveProperty('maxStalledCount');
  });
});
