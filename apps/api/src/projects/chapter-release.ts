import type { QueueService } from '../queue/queue.service';
import type { PrismaService } from '../prisma/prisma.service';
import { syncWorkChapterCount } from '../works/chapter-count';

/** Studio 5F — the job name on the `maintenance` queue (see MaintenanceProcessor.process). */
export const CHAPTER_RELEASE_JOB = 'chapter-release';

/** CS-9 — the every-minute sweep's job name on the same queue. */
export const CHAPTER_RELEASE_SWEEP_JOB = 'chapter-release-sweep';

export interface ChapterReleaseJob {
  chapterId: string;
  publishAt: string; // ISO — the date this job was enqueued for
  notifyFollowers: boolean;
  /** Set by a « maintenant » publish: the chapter is already online, only the fan-out is left. */
  inline?: boolean;
}

const FOLLOWER_PAGE = 500;

/** `Project.nextReleaseAt` (the Studio dashboard's « prochaine sortie »): the soonest scheduled chapter. */
export async function syncNextRelease(prisma: Pick<PrismaService, 'chapter' | 'project'>, workId: string): Promise<void> {
  const next = await prisma.chapter.findFirst({
    where: { workId, status: 'scheduled', publishAt: { gt: new Date() } },
    orderBy: { publishAt: 'asc' },
    select: { publishAt: true },
  });
  await prisma.project.updateMany({ where: { workId }, data: { nextReleaseAt: next?.publishAt ?? null } });
}

/**
 * Safety net for a lost delayed job (Redis flush, enqueue outage): every minute, release the scheduled
 * chapters whose date has passed. Safe on N instances: the flip is a guarded updateMany, so one wins.
 * Soft-deleted projects are filtered out in the query so they cannot starve the page.
 */
export async function releaseDueChapters(
  prisma: Pick<PrismaService, 'chapter' | 'work' | 'favorite' | 'project'>,
  queue: Pick<QueueService, 'enqueue'>,
): Promise<number> {
  const due = await prisma.chapter.findMany({
    where: { status: 'scheduled', publishAt: { lte: new Date() }, work: { project: { deletedAt: null } } },
    select: { id: true, publishAt: true, notifyFollowers: true },
    orderBy: { id: 'asc' },
    take: 200,
  });
  for (const c of due) {
    await releaseChapter(prisma, queue, { chapterId: c.id, publishAt: c.publishAt.toISOString(), notifyFollowers: c.notifyFollowers });
  }
  return due.length;
}

/**
 * Runs AT a chapter's release time (delayed job, the MC-4 close-call pattern):
 *  1. a due `scheduled` chapter goes `published` — guarded on status + date, so a stale job left by a
 *     reschedule to a LATER date is a no-op, and a re-delivery changes nothing;
 *  2. when the publisher ticked « Prévenir les abonnés de l'œuvre », every follower (`Favorite`) gets a
 *     `release` notification — one idempotent fan-out job each, paged, never inline in the request.
 *
 * ponytail: the job IS the scheduler. If Redis loses it the chapter stays `scheduled` past its date;
 * the Studio shows that and « Publier le chapitre » re-publishes it now. Add a minute cron sweeping
 * `status: scheduled, publishAt <= now` if that ever happens in practice.
 */
export async function releaseChapter(
  prisma: Pick<PrismaService, 'chapter' | 'work' | 'favorite' | 'project'>,
  queue: Pick<QueueService, 'enqueue'>,
  job: ChapterReleaseJob,
): Promise<void> {
  const now = new Date();
  const chapter = await prisma.chapter.findUnique({
    where: { id: job.chapterId },
    select: { id: true, workId: true, status: true, publishAt: true },
  });
  if (!chapter || chapter.publishAt > now) return;
  // CS-16: a soft-deleted project never publishes; its chapters stay scheduled (a restore releases them).
  if (!(await prisma.project.findFirst({ where: { workId: chapter.workId, deletedAt: null }, select: { id: true } }))) return;

  let flipped = false;
  let online = chapter.status === 'published';
  if (chapter.status === 'scheduled') {
    const { count } = await prisma.chapter.updateMany({
      where: { id: chapter.id, status: 'scheduled', publishAt: { lte: now } },
      data: { status: 'published' },
    });
    if (count > 0) {
      online = true;
      flipped = true;
      await syncWorkChapterCount(prisma, chapter.workId);
      await syncNextRelease(prisma, chapter.workId);
    }
  }

  // Only for the date it was asked for: a chapter rescheduled EARLIER was announced by its new job.
  // Only whoever flipped it (the delayed job OR the sweep, never both) or a live publish announces it.
  if (!online || !job.notifyFollowers || !(flipped || job.inline) || chapter.publishAt.getTime() !== new Date(job.publishAt).getTime()) return;
  let cursor: string | null = null;
  for (;;) {
    const rows: { id: string; accountId: string }[] = await prisma.favorite.findMany({
      where: { workId: chapter.workId },
      select: { id: true, accountId: true },
      orderBy: { id: 'asc' },
      take: FOLLOWER_PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const r of rows) {
      await queue.enqueue(
        'notifications-fanout',
        'release',
        { recipientId: r.accountId, type: 'release', refId: chapter.id },
        { idempotencyKey: `release-${chapter.id}-${r.accountId}` },
      );
    }
    if (rows.length < FOLLOWER_PAGE) return;
    cursor = rows[rows.length - 1]!.id;
  }
}
