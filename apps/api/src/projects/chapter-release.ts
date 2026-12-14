import type { QueueService } from '../queue/queue.service';
import type { PrismaService } from '../prisma/prisma.service';
import { Logger } from '@nestjs/common';
import { nextReleaseSlot } from '@encre-et-plume/shared';
import { PUBLIC_CONTENT } from '../moderation/visibility';
import { syncWorkChapterCount } from '../works/chapter-count';
import { commitChapterPublish } from './chapter-publish';
import { rightsStatus } from './rights';
import type { FollowsService } from '../follows/follows.service';
import type { BlocksService } from '../blocks/blocks.service';

/**
 * AD-13 ruling: a suspension blocks the person's own actions (SessionGuard), NOT chapters they scheduled earlier: those
 * still publish on their date. A ban is different (its cascade hides the person's published works and the account's
 * content stays out of PUBLIC_CONTENT).
 */
/** Studio 5F — the job name on the `maintenance` queue (see MaintenanceProcessor.process). */
export const CHAPTER_RELEASE_JOB = 'chapter-release';

/** CS-9 — the every-minute sweep's job name on the same queue. */
export const CHAPTER_RELEASE_SWEEP_JOB = 'chapter-release-sweep';

export interface ChapterReleaseJob {
  chapterId: string;
  publishAt: string; // ISO — the date this job was enqueued for
  notifyFollowers: boolean;
}

const FOLLOWER_PAGE = 500;
const STALE_CLAIM_MS = 10 * 60 * 1000;
const logger = new Logger('chapter-release');

/** `Project.nextReleaseAt` (the Studio dashboard's « prochaine sortie »): the soonest scheduled chapter. */
export async function syncNextRelease(prisma: Pick<PrismaService, 'chapter' | 'project'>, workId: string): Promise<void> {
  const next = await prisma.chapter.findFirst({
    where: { workId, status: 'scheduled', publishAt: { gt: new Date() } },
    orderBy: { publishAt: 'asc' },
    select: { publishAt: true },
  });
  await prisma.project.updateMany({ where: { workId }, data: { nextReleaseAt: next?.publishAt ?? null } });
}

type ReleasePrisma = Pick<PrismaService, 'chapter' | 'work' | 'favorite' | 'releaseFollow' | 'project' | 'workCreator' | 'rightsAgreement'>;

/** PUB-1/PUB-4: who hears about a release besides the work's favorites: the creators' followers. */
export type ReleaseAudience = Pick<FollowsService, 'followerIds'> & Pick<BlocksService, 'blockedPairIds'>;

/**
 * Runs AT a chapter's release time (delayed job, the MC-4 close-call pattern) and from the every-minute
 * sweep (`releaseDueChapters`):
 *  1. a due `scheduled` chapter goes `published`, guarded on status + date, so a stale job left by a
 *     reschedule to a LATER date is a no-op and a re-delivery changes nothing; the rhythm then proposes
 *     the next slot (`scheduleNextRelease`);
 *  2. when the publisher ticked « Prévenir les abonnés de l'œuvre », every follower (`Favorite`) and every
 *     follower of a current creator (PUB-4, deduplicated, no blocked pair, no soft-deleted account) gets a
 *     `release` notification. The announce is claimed first (`announcedAt`, a guarded updateMany; `announceDoneAt` marks completion, and a
 *     claim older than 10 minutes that never completed is retaken) and the
 *     claim is released if the fan-out fails, so a crash or a queue outage after the flip is retried by
 *     the job's retry or the sweep, and a follower is told exactly once.
 */
export async function releaseChapter(
  prisma: ReleasePrisma,
  queue: Pick<QueueService, 'enqueue'>,
  audience: ReleaseAudience,
  job: ChapterReleaseJob,
): Promise<void> {
  const now = new Date();
  const chapter = await prisma.chapter.findUnique({
    where: { id: job.chapterId },
    select: { id: true, workId: true, status: true, publishAt: true, notifyFollowers: true, announceDoneAt: true },
  });
  if (!chapter || chapter.publishAt > now) return;
  // CS-16: a soft-deleted project never publishes; its chapters stay scheduled (a restore releases them).
  if (!(await prisma.project.findFirst({ where: { workId: chapter.workId, deletedAt: null }, select: { id: true } }))) return;

  let online = chapter.status === 'published';
  // CS-11: terms changed or a member joined since it was scheduled: it waits, still scheduled, until every current
  // member accepted the rights in force; the every-minute sweep releases it then.
  if (chapter.status === 'scheduled' && (await rightsStatus(prisma, chapter.workId)).pending.length > 0) return;
  if (chapter.status === 'scheduled') {
    const { count } = await prisma.chapter.updateMany({
      where: { id: chapter.id, status: 'scheduled', publishAt: { lte: now } },
      data: { status: 'published' },
    });
    if (count > 0) {
      online = true;
      await syncWorkChapterCount(prisma, chapter.workId);
      await syncNextRelease(prisma, chapter.workId);
      try {
        await scheduleNextRelease(prisma as PrismaService, queue, chapter.workId, chapter.publishAt);
      } catch (e) {
        // Never let the rhythm's next slot delay this chapter's announce.
        logger.error(`next release scheduling failed for ${chapter.workId}: ${(e as Error).message}`);
      }
    }
  }

  if (!online || !chapter.notifyFollowers || chapter.announceDoneAt) return;
  // AD-4: a moderation-hidden work is not announced (the chapter may be online); the sweep announces it after a restore.
  if (!(await prisma.work.findFirst({ where: { id: chapter.workId, ...PUBLIC_CONTENT }, select: { id: true } }))) return;
  // Claim = a timestamp; a claim older than STALE_CLAIM_MS that never completed (crash mid fan-out) is retaken.
  const { count: claimed } = await prisma.chapter.updateMany({
    where: {
      id: chapter.id,
      announceDoneAt: null,
      OR: [{ announcedAt: null }, { announcedAt: { lt: new Date(now.getTime() - STALE_CLAIM_MS) } }],
    },
    data: { announcedAt: now },
  });
  if (claimed === 0) return;
  try {
    await fanOutRelease(prisma, queue, audience, chapter.id, chapter.workId);
  } catch (e) {
    await prisma.chapter.updateMany({ where: { id: chapter.id, announceDoneAt: null }, data: { announcedAt: null } });
    throw e;
  }
  // Outside the try: a failed completion write must not clear the claim (the stale retake covers it).
  await prisma.chapter.updateMany({ where: { id: chapter.id }, data: { announceDoneAt: new Date() } });
}

async function fanOutRelease(
  prisma: ReleasePrisma,
  queue: Pick<QueueService, 'enqueue'>,
  audience: ReleaseAudience,
  chapterId: string,
  workId: string,
): Promise<void> {
  const creators = (await prisma.workCreator.findMany({ where: { workId, retiredAt: null }, select: { accountId: true } })).map((c) => c.accountId);
  const skip = new Set(creators); // the creators know; a blocked pair with any creator hears nothing
  for (const c of creators) for (const id of await audience.blockedPairIds(c)) skip.add(id);
  const send = async (recipientId: string) => {
    if (skip.has(recipientId)) return;
    skip.add(recipientId); // deduplicates favorites against followers (and followers across creators)
    await queue.enqueue(
      'notifications-fanout',
      'release',
      { recipientId, type: 'release', refId: chapterId },
      { idempotencyKey: `release-${chapterId}-${recipientId}` },
    );
  };

  // Favorites (DR-9) and explicit release follows (DR-15): same paging, deduplicated by `send`.
  for (const model of ['favorite', 'releaseFollow'] as const) {
    let cursor: string | null = null;
    for (;;) {
      const rows: { id: string; accountId: string }[] = await (prisma[model] as typeof prisma.favorite).findMany({
        where: { workId, account: { deletedAt: null } },
        select: { id: true, accountId: true },
        orderBy: { id: 'asc' },
        take: FOLLOWER_PAGE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      for (const r of rows) await send(r.accountId);
      if (rows.length < FOLLOWER_PAGE) break;
      cursor = rows[rows.length - 1]!.id;
    }
  }
  for (const creatorId of creators) {
    let next: string | null | undefined;
    do {
      const page = await audience.followerIds(creatorId, next ?? undefined, FOLLOWER_PAGE);
      for (const id of page.ids) await send(id);
      next = page.nextCursor;
    } while (next);
  }
}

/**
 * CS-9 « schedules the next per cadence »: once a chapter is online and the project announces a rhythm,
 * the next slot is `from` + rhythm. If the next draft chapter passes the publish gate (the same
 * `commitChapterPublish` a member's click runs) it is scheduled at that slot with the usual delayed job;
 * otherwise nothing is published and the project's leaders are told the slot and that it is not ready.
 * Never bypasses the gate; does nothing if a release is already scheduled.
 */
export async function scheduleNextRelease(
  prisma: PrismaService,
  queue: Pick<QueueService, 'enqueue'>,
  workId: string,
  from: Date,
): Promise<void> {
  const project = await prisma.project.findFirst({
    where: { workId, deletedAt: null, archivedAt: null, work: PUBLIC_CONTENT }, // same conditions as the manual publish, and never while moderation-hidden
    select: { id: true, ownerId: true, rhythm: true, work: { select: { creators: { where: { retiredAt: null, groupRole: { in: ['leader', 'coleader'] } }, select: { accountId: true } } } } },
  });
  const slot = nextReleaseSlot(from, project?.rhythm);
  const now = new Date();
  if (!project || !slot || slot <= now) return;
  if (await prisma.chapter.findFirst({ where: { workId, status: 'scheduled', publishAt: { gt: now } }, select: { id: true } })) return;
  const next = await prisma.chapter.findFirst({
    where: { workId, status: 'draft' },
    orderBy: { number: 'asc' },
    select: { id: true, workId: true, number: true, coverImage: true, resume: true, premium: true, allowComments: true, allowOffline: true, readingVersion: true },
  });
  if (!next) return;

  const res = await commitChapterPublish(prisma, next, { ...next, notifyFollowers: true }, slot, now, false);
  if ('blockers' in res) {
    const day = slot.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', timeZone: 'Europe/Paris' });
    const leaders = new Set([project.ownerId, ...(project.work?.creators ?? []).map((c) => c.accountId)]);
    for (const recipientId of leaders) {
      await queue.enqueue(
        'notifications-fanout',
        'project-activity',
        { recipientId, type: 'project_activity', refId: project.id, message: `Le prochain créneau de sortie est le ${day}, mais le chapitre ${next.number} n’est pas prêt à être publié.` },
        { idempotencyKey: `next-slot-${next.id}-${slot.getTime()}-${recipientId}` },
      );
    }
    return;
  }
  const rel: ChapterReleaseJob = { chapterId: next.id, publishAt: slot.toISOString(), notifyFollowers: true };
  await queue.enqueue('maintenance', CHAPTER_RELEASE_JOB, rel, {
    delayMs: slot.getTime() - now.getTime(),
    idempotencyKey: `chapter-release-${next.id}-${slot.getTime()}`,
  });
  await syncNextRelease(prisma, workId);
}

const UNANNOUNCED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Safety net for a lost delayed job or a crash between the flip and the announce (Redis flush, queue
 * outage): every minute, release the scheduled chapters whose date has passed AND re-announce the
 * recently published ones whose announce was never claimed. Safe on N instances: the flip and the claim
 * are guarded updateManys, so one wins. Soft-deleted projects are filtered out in the query so they
 * cannot starve the page.
 */
export async function releaseDueChapters(prisma: ReleasePrisma, queue: Pick<QueueService, 'enqueue'>, audience: ReleaseAudience): Promise<number> {
  const now = new Date();
  let n = 0;
  // Paged by id to the end: a chapter held for CS-11 consents stays due, and must never starve the ones behind it.
  for (let cursor: string | undefined; ; ) {
    const due = await prisma.chapter.findMany({
      where: {
        work: { project: { deletedAt: null } },
        OR: [
          { status: 'scheduled', publishAt: { lte: now } },
          { status: 'published', notifyFollowers: true, announceDoneAt: null, work: PUBLIC_CONTENT, publishAt: { lte: now, gt: new Date(now.getTime() - UNANNOUNCED_WINDOW_MS) } },
        ],
      },
      select: { id: true, publishAt: true, notifyFollowers: true },
      orderBy: { id: 'asc' },
      take: 200,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const c of due) {
      await releaseChapter(prisma, queue, audience, { chapterId: c.id, publishAt: c.publishAt.toISOString(), notifyFollowers: c.notifyFollowers });
    }
    n += due.length;
    if (due.length < 200) return n;
    cursor = due[due.length - 1].id;
  }
}
