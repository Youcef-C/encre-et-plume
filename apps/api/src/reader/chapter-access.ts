import { ForbiddenException } from '@nestjs/common';
import { isActiveSupporter, type EntitlementDb } from '../payments/entitlement';

/** May this viewer read the premium chapters of this work? (MR-1: an active supporter of the work.) */
export async function mayReadPremium(db: EntitlementDb, workId: string, viewerId?: string): Promise<boolean> {
  return !!viewerId && isActiveSupporter(db, viewerId, 'project', workId);
}

/**
 * Who may read a chapter, beyond publication. ONE decision for the reader, the chapter list and the
 * chapter's comments: a premium chapter opens for an active supporter of its work, for no one else.
 */
export async function assertChapterUnlocked(
  db: EntitlementDb,
  chapter: { premium: boolean; workId: string | null },
  viewerId?: string,
): Promise<void> {
  // Fails closed: a premium chapter whose work is unknown stays locked.
  if (!chapter.premium || (chapter.workId && (await mayReadPremium(db, chapter.workId, viewerId)))) return;
  throw new ForbiddenException({ statusCode: 403, message: 'Chapitre verrouillé', reason: 'premium' });
}
