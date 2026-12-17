import { ConflictException, type Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { RedisService } from '../redis/redis.service';
import { syncWorkChapterCount } from '../works/chapter-count';
import { PUBLIC_LIST_CACHES } from '../moderation/visibility';
import { syncNextRelease } from './chapter-release';

export type OfflineChapter = { id: string; number: number; title: string | null; status: string };

/**
 * PUB-1 « Dépublier », the state change itself, shared by POST /chapters/:id/unpublish and CS-16 « Supprimer le
 * projet ». Runs in the caller's transaction, which already holds the Project row lock (the publish path's lock), so
 * the « anything still online? » read below cannot race a publish. Readers lose each chapter: it goes back to draft
 * (a pending release job finds a draft and does nothing), its reader planches are dropped (rebuilt by the next
 * publish). The last chapter online takes the œuvre out of the catalogue, sitemap, search, rankings and feeds
 * (`Work.publishedAt`, and the archive's parked date). Earnings, subscriptions, reading history, comments and likes
 * are untouched. Each chapter lands in the group history (the GroupEvent trigger mirrors it to the action log).
 */
export async function takeChaptersOffline(
  tx: Prisma.TransactionClient,
  by: { projectId: string; workId: string; actorId: string },
  chapters: OfflineChapter[],
): Promise<void> {
  const { projectId, workId, actorId } = by;
  for (const c of chapters) {
    const { count } = await tx.chapter.updateMany({
      where: { id: c.id, status: c.status as 'published' | 'scheduled' },
      data: { status: 'draft', announcedAt: null, announceDoneAt: null, rightsHeldAt: null, notifyFollowers: false },
    });
    if (!count) throw new ConflictException('Le chapitre a changé entre-temps, rechargez la page.');
    // Derived from the board on publish; left behind, a later chapter delete would orphan them onto the work grid.
    await tx.planche.deleteMany({ where: { chapterId: c.id } });
    await tx.groupEvent.create({ data: { projectId, workId, actorId, kind: 'chapter_unpublished', after: { chapterNumber: c.number, title: c.title } } });
  }
  if (!(await tx.chapter.count({ where: { workId, status: { in: ['published', 'scheduled'] } } }))) {
    // The first-publication date stays on the chapters (firstPublishedAt): a republish restores it (chapter-publish.ts).
    await tx.work.update({ where: { id: workId }, data: { publishedAt: null } });
    await tx.project.updateMany({ where: { workId }, data: { archivedPublishedAt: null } });
  }
}

/** After the commit: the derived counters, then best effort the cached work page and public lists, and the bell's « nouveau chapitre » notices. */
export async function afterChaptersOffline(
  prisma: PrismaService,
  redis: Pick<RedisService, 'del' | 'delByPattern'>,
  logger: Logger,
  workId: string,
  chapterIds: string[],
): Promise<void> {
  await syncWorkChapterCount(prisma, workId);
  await syncNextRelease(prisma, workId);
  try {
    const work = await prisma.work.findUnique({ where: { id: workId }, select: { slug: true } });
    if (work) {
      await redis.del(`work:${work.slug}`);
      await redis.delByPattern(`work:${work.slug}:*`); // its chapter and planche lists
    }
    for (const pattern of PUBLIC_LIST_CACHES) await redis.delByPattern(pattern);
  } catch (e) {
    logger.error(`unpublish cache drop failed for ${workId}: ${(e as Error).message}`); // best-effort: the 60 s TTLs catch up
  }
  if (!chapterIds.length) return;
  try {
    // Literal type in the SQL so the partial index (refId WHERE type = 'release') serves it.
    await prisma.$executeRaw`DELETE FROM "Notification" WHERE "type" = 'release' AND "refId" = ANY(${chapterIds}::uuid[])`;
  } catch (e) {
    logger.error(`release notices cleanup failed for ${chapterIds.join(',')}: ${(e as Error).message}`); // best-effort: the unpublish is committed
  }
}
