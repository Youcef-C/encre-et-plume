import type { Prisma } from '@prisma/client';
import type { ContentModeration, ContentType } from '@encre-et-plume/shared';
import { moderationViewer } from './moderation';

/**
 * AD-4: THE public visibility of a work or an illustration: published and not revoked by the editorial
 * staff. Every public read spreads it into its `where` (a chapter reaches it through `work: PUBLIC_CONTENT`):
 * catalog, sitemap, home, search, gallery, collections, ranking, profiles, work page lists, reader,
 * reading history, lists, reactions, contests, comment/review/report targets, share. Never a copy of it.
 *
 * The only reads of a revoked row are the work page and the illustration detail, which still serve it to
 * its current creators and the staff with the notice (`mayViewHidden` + `revokeNotices`), and the staff
 * console (GET /admin/content).
 */
export const PUBLIC_CONTENT = { publishedAt: { not: null }, moderationStatus: 'visible' } as const;

/** The 60 s public list caches (DR-13's trending job drops them too): a revoke or a restore shows at once. */
export const PUBLIC_LIST_CACHES = ['home:*', 'catalog:list:*', 'gallery:list:*', 'collections:list:*', 'ranking:*'] as const;

/** The same rule on a row already loaded. */
export const isPublicContent = (row: { publishedAt: Date | null; moderationStatus: string }) => row.publishedAt !== null && row.moderationStatus === 'visible';

/** The current creators of a work (a retired one keeps the credit, not the access), or an illustration's artist. */
export async function contentOwnerIds(prisma: Prisma.TransactionClient, type: ContentType, id: string): Promise<string[]> {
  if (type === 'work') {
    const rows = await prisma.workCreator.findMany({ where: { workId: id, retiredAt: null }, select: { accountId: true } });
    return rows.map((r) => r.accountId);
  }
  const i = await prisma.illustration.findUnique({ where: { id }, select: { artistId: true } });
  return i?.artistId ? [i.artistId] : [];
}

/** A revoked work or illustration stays readable by its current creators and the staff; everyone else gets the 404. */
export async function mayViewHidden(prisma: Prisma.TransactionClient, viewerId: string | undefined, type: ContentType, id: string): Promise<boolean> {
  if (!viewerId) return false;
  return (await moderationViewer(prisma, viewerId, await contentOwnerIds(prisma, type, id))).can;
}

/** The notice of revoked items: their latest revoke (motif and date), read from the append-only history. */
export async function revokeNotices(prisma: Prisma.TransactionClient, type: ContentType, ids: string[]): Promise<Map<string, ContentModeration>> {
  const out = new Map<string, ContentModeration>();
  if (!ids.length) return out;
  const rows = await prisma.moderationAction.findMany({
    where: { targetType: type, targetId: { in: ids }, action: 'hide' },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { targetId: true, note: true, createdAt: true },
  });
  for (const r of rows) if (!out.has(r.targetId)) out.set(r.targetId, { motif: r.note, at: r.createdAt.toISOString() });
  return out;
}
