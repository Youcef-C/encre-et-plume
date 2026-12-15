import type { Job, WorkerOptions } from 'bullmq';
import type { QueueName } from '@encre-et-plume/shared';

export const QUEUE_PROCESSORS = Symbol('QUEUE_PROCESSORS');

/** Contract WorkerRunner consumes; each processor implements it. Keeps queue wiring out of feature code. */
export interface JobProcessor<T = unknown> {
  readonly queue: QueueName;
  /** BullMQ Worker concurrency. Default 5. */
  readonly concurrency?: number;
  /** F-16: this queue's own stall handling (BullMQ defaults otherwise: lock 30 s, one stall recovery). */
  readonly workerOptions?: Pick<WorkerOptions, 'lockDuration' | 'maxStalledCount'>;
  process(data: T, job: Job): Promise<void>;
  /** Called once the job is dead-lettered (last attempt failed, or stalled past BullMQ's limit): a processor that
   *  keeps a record of its own (a status row) fails it here, since `process` never got to. */
  onDeadLetter?(data: T, err: Error): Promise<void>;
}
