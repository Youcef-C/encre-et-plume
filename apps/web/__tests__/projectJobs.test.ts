// CS-9 / CS-12 — a project job is polled until it settles; the wait is bounded and stops when aborted.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ProjectJobItem } from '@encre-et-plume/shared';

vi.mock('../lib/api', () => ({ getProjectJob: vi.fn() }));
import * as api from '../lib/api';
import { runProjectJob } from '../lib/projectJobs';

const job = (o: Partial<ProjectJobItem>): ProjectJobItem => ({ id: 'j1', format: 'chapter-pdf', status: 'pending', url: null, projectSlug: null, error: null, createdAt: '', ...o });

describe('runProjectJob', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('polls a pending job until it is ready', async () => {
    vi.mocked(api.getProjectJob).mockResolvedValueOnce(job({})).mockResolvedValueOnce(job({ status: 'ready', url: 'https://s3/x' }));
    const p = runProjectJob(() => Promise.resolve(job({})));
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(p).resolves.toMatchObject({ status: 'ready', url: 'https://s3/x' });
    expect(api.getProjectJob).toHaveBeenCalledTimes(2);
  });

  it('a failed job rejects with its reason, as an API error the UI can show', async () => {
    vi.mocked(api.getProjectJob).mockResolvedValueOnce(job({ status: 'failed', error: 'Ce chapitre n’a pas encore de scénario.' }));
    const p = runProjectJob(() => Promise.resolve(job({})));
    const caught = p.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await caught).toMatchObject({ statusCode: 422, message: 'Ce chapitre n’a pas encore de scénario.' });
  });

  it('gives up after the deadline, and stops at once when aborted', async () => {
    vi.mocked(api.getProjectJob).mockResolvedValue(job({}));
    const late = runProjectJob(() => Promise.resolve(job({}))).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(await late).toMatchObject({ statusCode: 408 });

    vi.mocked(api.getProjectJob).mockClear();
    const ctl = new AbortController();
    const aborted = runProjectJob(() => Promise.resolve(job({})), ctl.signal).catch((e: unknown) => e);
    ctl.abort();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await aborted).toBeInstanceOf(DOMException);
    expect(api.getProjectJob).not.toHaveBeenCalled();
  });
});
