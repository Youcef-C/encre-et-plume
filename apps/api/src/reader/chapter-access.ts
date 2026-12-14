import { ForbiddenException } from '@nestjs/common';

/**
 * Who may read a chapter, beyond publication. One decision for the reader and for the chapter's comments:
 * premium chapters are locked for everyone until an access/subscription system exists (B7); when the
 * money stream adds unlocking, this is the only place to change.
 */
export function assertChapterUnlocked(chapter: { premium: boolean }, _viewerId?: string): void {
  if (chapter.premium) {
    throw new ForbiddenException({ statusCode: 403, message: 'Chapitre verrouillé', reason: 'premium' });
  }
}
