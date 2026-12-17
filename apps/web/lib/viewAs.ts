'use client';

// Task 25 « Voir en tant que »: an admin browses the site as one account, read-only. The API is the guarantee (every
// write answers 403 « Lecture seule », shown as a toast); this lock only spares the admin a click that cannot work.
import { VIEW_AS_READ_ONLY_MESSAGE, type AccountSummary, type UserRole } from '@encre-et-plume/shared';
import { useSession } from './session';
import { startViewAs } from './api';
import { apiErrorMessage } from './apiError';

/** The shared write lock. Spread `lock` LAST on a write control: disabled with the « Lecture seule » hint in the mode. */
export function useReadOnly(): { readOnly: boolean; lock: { disabled?: true; title?: string } } {
  const readOnly = !!useSession().account?.viewAs;
  return { readOnly, lock: readOnly ? { disabled: true, title: VIEW_AS_READ_ONLY_MESSAGE } : {} };
}

/** The entry points: admins only, never on an admin account or on themself (the API refuses both too). */
export function canViewAs(me: AccountSummary | null, target: { id: string; role: UserRole }): boolean {
  return me?.role === 'admin' && !me.viewAs && target.id !== me.id && target.role !== 'admin';
}

/** Starts the mode, then a full reload (fresh session, no socket left from before) into the person's home. A refusal
 *  goes to `onError` (the caller's toast). */
export async function viewAs(target: { id: string; role: UserRole }, onError: (message: string) => void): Promise<void> {
  try {
    await startViewAs(target.id);
  } catch (err) {
    onError(apiErrorMessage(err, 'Impossible de voir le site en tant que cette personne.'));
    return;
  }
  window.location.assign(target.role === 'editor' ? '/espace-editeur' : '/');
}
