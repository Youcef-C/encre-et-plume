// CS-9 / CS-12 — wait for a background project job (an export, a duplicate). The API answers at once with a
// pending job; this polls GET /project-jobs/:id with a growing delay, for 10 minutes at most, and stops at
// once when the caller aborts (the menu or the page went away). Rejections are ApiError-shaped.
import type { ApiError, ProjectJobItem } from '@encre-et-plume/shared';
import { getProjectJob } from './api';

const DEADLINE_MS = 10 * 60_000;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const abort = () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    if (signal?.aborted) return abort();
    t = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });

export async function runProjectJob(start: () => Promise<ProjectJobItem>, signal?: AbortSignal): Promise<ProjectJobItem> {
  let job = await start();
  const deadline = Date.now() + DEADLINE_MS;
  let delay = 1000;
  while (job.status === 'pending') {
    if (Date.now() > deadline) throw { statusCode: 408, message: 'Cette opération prend plus de temps que prévu. Réessayez plus tard.', error: 'Timeout' } satisfies ApiError;
    await sleep(delay, signal);
    delay = Math.min(delay * 1.5, 5000);
    job = await getProjectJob(job.id);
  }
  if (job.status === 'failed') throw { statusCode: 422, message: job.error ?? 'L’opération a échoué.', error: 'Failed' } satisfies ApiError;
  return job;
}

/** Start the browser download of a signed URL (served as an attachment: the page stays where it is). */
export function downloadFile(url: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
