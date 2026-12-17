import { AsyncLocalStorage } from 'node:async_hooks';

interface RequestStore {
  requestId: string;
  userId?: string;
  /** Task 25: set by ViewAsGuard while an admin views the site as `targetId` (read-only). */
  viewAs?: { adminId: string; targetId: string };
}

/** F-9: per-request correlation id store via stdlib AsyncLocalStorage (no library). */
export const requestContext = new AsyncLocalStorage<RequestStore>();

export function getRequestId(): string | undefined {
  return requestContext.getStore()?.requestId;
}

/** Called after auth resolves to enrich logs and Sentry captures with the real user id. */
export function setUserId(id: string): void {
  const store = requestContext.getStore();
  if (store) store.userId = id;
}

/**
 * Task 25: the « Voir en tant que » mode of the current request, if any. Reads that write as a side effect (counters,
 * lazy repairs, session touches) skip the write when it is set; ActionLogService and QueueService refuse to act as the target.
 */
export function viewingAs(): RequestStore['viewAs'] {
  return requestContext.getStore()?.viewAs;
}
