/** PE-6: the notifications-fanout job that announces published contest results, and its (one) job-id format. */
export const CONTEST_RESULTS_JOB = 'contest-results';

/** First enqueue: `contest-results-<contestId>`; the sweep adds a time bucket so a failed job's id never blocks the next window. */
export const contestResultsJobId = (contestId: string, bucket?: number) => `contest-results-${contestId}${bucket === undefined ? '' : `-${bucket}`}`;
