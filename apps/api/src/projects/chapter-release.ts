import type { QueueService } from '../queue/queue.service';
import type { PrismaService } from '../prisma/prisma.service';
import { Logger } from '@nestjs/common';
import { nextReleaseSlot } from '@encre-et-plume/shared';
import { PUBLIC_CONTENT } from '../moderation/visibility';
import { syncWorkChapterCount } from '../works/chapter-count';
import { commitChapterPublish } from './chapter-publish';
import { rightsStatus, rightsStatusMany } from './rights';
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

type ReleasePrisma = Pick<PrismaService, 'chapter' | 'work' | 'favorite' | 'releaseFollow' | 'project' | 'workCreator' | 'rightsAgreement' | 'rightsConsent' | '$transaction'>;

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
): Promise<boolean> {
  const now = new Date();
  const chapter = await prisma.chapter.findUnique({
    where: { id: job.chapterId },
    select: { id: true, workId: true, number: true, status: true, publishAt: true, notifyFollowers: true, announceDoneAt: true },
  });
  if (!chapter || chapter.publishAt > now) return false;
  // CS-16: a soft-deleted project never publishes (its delete took the scheduled chapters back to draft).
  if (!(await prisma.project.findFirst({ where: { workId: chapter.workId, deletedAt: null }, select: { id: true } }))) return false;

  let online = chapter.status === 'published';
  let released = false;
  if (chapter.status === 'scheduled') {
    // CS-11: the rights gate and the flip in ONE transaction, with the publish path's lock order (Project, then Work,
    // both shared here): a terms change or a consent (Work FOR NO KEY UPDATE) cannot slip between the read and the
    // flip. Terms changed or a rights-holder joined since it was scheduled: it is HELD (still scheduled) until every
    // rights-holder accepted the agreement in force. The group is told once; the agreement's completion lifts the hold.
    const outcome = await prisma.$transaction(async (tx) => {
      const live = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Project" WHERE "workId" = ${chapter.workId}::uuid AND "deletedAt" IS NULL FOR SHARE`;
      if (!live.length) return { gone: true } as const;
      await tx.$queryRaw`SELECT "id" FROM "Work" WHERE "id" = ${chapter.workId}::uuid FOR SHARE`;
      const rights = await rightsStatus(tx, chapter.workId);
      if (rights.pending.length > 0) {
        const { count } = await tx.chapter.updateMany({ where: { id: chapter.id, status: 'scheduled', rightsHeldAt: null }, data: { rightsHeldAt: now } });
        return { held: true, newlyHeld: count > 0, agreementId: rights.agreement?.id ?? null } as const;
      }
      const { count } = await tx.chapter.updateMany({
        where: { id: chapter.id, status: 'scheduled', publishAt: { lte: now } },
        data: { status: 'published', rightsHeldAt: null, onlineAt: now }, // PUB-1: the real go-live, later than announced when held
      });
      if (count) await tx.chapter.updateMany({ where: { id: chapter.id, firstPublishedAt: null }, data: { firstPublishedAt: now } });
      return { released: count > 0 } as const;
    });
    if ('gone' in outcome) return false;
    if ('held' in outcome) {
      if (outcome.newlyHeld) await tellHold(prisma, queue, chapter, outcome.agreementId, now);
      return false;
    }
    released = outcome.released;
    if (released) {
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

  if (!online || !chapter.notifyFollowers || chapter.announceDoneAt) return released;
  // AD-4: a moderation-hidden work is not announced (the chapter may be online); the sweep announces it after a restore.
  if (!(await prisma.work.findFirst({ where: { id: chapter.workId, ...PUBLIC_CONTENT }, select: { id: true } }))) return released;
  // Claim = a timestamp; a claim older than STALE_CLAIM_MS that never completed (crash mid fan-out) is retaken.
  const { count: claimed } = await prisma.chapter.updateMany({
    where: {
      id: chapter.id,
      announceDoneAt: null,
      OR: [{ announcedAt: null }, { announcedAt: { lt: new Date(now.getTime() - STALE_CLAIM_MS) } }],
    },
    data: { announcedAt: now },
  });
  if (claimed === 0) return released;
  try {
    await fanOutRelease(prisma, queue, audience, chapter.id, chapter.workId);
  } catch (e) {
    await prisma.chapter.updateMany({ where: { id: chapter.id, announceDoneAt: null }, data: { announcedAt: null } });
    throw e;
  }
  // Outside the try: a failed completion write must not clear the claim (the stale retake covers it).
  await prisma.chapter.updateMany({ where: { id: chapter.id }, data: { announceDoneAt: new Date() } });
  return released;
}

/**
 * CS-11: a due chapter waits on the rights. Marked once (the guarded `rightsHeldAt` write in releaseChapter), and only
 * then are the current members told, through the fan-out queue, with a link to « Droits & licence ». The every-minute
 * sweep skips held chapters; `syncRightsOptOuts` lifts the hold when the agreement completes and `unholdChapters`
 * re-checks the rest.
 */
async function tellHold(
  prisma: ReleasePrisma,
  queue: Pick<QueueService, 'enqueue'>,
  chapter: { id: string; workId: string; number: number },
  agreementId: string | null,
  now: Date,
): Promise<void> {
  const [work, members] = await Promise.all([
    prisma.work.findUnique({ where: { id: chapter.workId }, select: { title: true } }),
    prisma.workCreator.findMany({ where: { workId: chapter.workId, retiredAt: null, account: { deletedAt: null } }, select: { accountId: true } }),
  ]);
  for (const m of members) {
    try {
      await queue.enqueue(
        'notifications-fanout',
        'rights-hold',
        {
          recipientId: m.accountId,
          type: 'project_activity',
          refId: agreementId,
          message: `Le chapitre ${chapter.number} de « ${work?.title ?? ''} » attend l'accord de chaque titulaire des droits & licence : sa sortie reprendra dès que tout le monde aura accepté.`,
        },
        { idempotencyKey: `rights-hold-${chapter.id}-${now.getTime()}-${m.accountId}` },
      );
    } catch (e) {
      logger.warn(`rights hold notice not queued for chapter ${chapter.id}: ${(e as Error).message}`);
    }
  }
}

/**
 * CS-11 safety net, every 10 minutes: re-check the held chapters and lift the hold of those whose work's agreement is
 * now complete (a departure or an erasure can complete it without a consent); the every-minute sweep then releases
 * them. Bounded (`pages` pages of 200 per run) and RESUMED: it starts after `after` (the last id the previous run saw)
 * and returns where it stopped (null = it reached the end, the next run starts over), so chapters still pending at the
 * front can never starve the ones behind them.
 */
export async function unholdChapters(prisma: ReleasePrisma, after: string | null = null, pages = 10): Promise<{ lifted: number; cursor: string | null }> {
  let lifted = 0;
  let cursor = after;
  for (let i = 0; i < pages; i++) {
    const held = await prisma.chapter.findMany({
      where: { status: 'scheduled', rightsHeldAt: { not: null }, ...(cursor ? { id: { gt: cursor } } : {}) },
      select: { id: true, workId: true },
      orderBy: { id: 'asc' },
      take: 200,
    });
    const states = await rightsStatusMany(prisma, held.map((h) => h.workId));
    const ready = held.filter((h) => states.get(h.workId)?.pending.length === 0).map((h) => h.id);
    if (ready.length) lifted += (await prisma.chapter.updateMany({ where: { id: { in: ready }, rightsHeldAt: { not: null } }, data: { rightsHeldAt: null } })).count;
    if (held.length < 200) return { lifted, cursor: null };
    cursor = held[held.length - 1].id;
  }
  return { lifted, cursor };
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
  // Paged by id to the end, so a full page can never starve the chapters behind it.
  for (let cursor: string | undefined; ; ) {
    const due = await prisma.chapter.findMany({
      where: {
        work: { project: { deletedAt: null } },
        OR: [
          // CS-11: a held chapter is not re-checked every minute (unholdChapters / the agreement's completion lift it).
          { status: 'scheduled', publishAt: { lte: now }, rightsHeldAt: null },
          { status: 'published', notifyFollowers: true, announceDoneAt: null, work: PUBLIC_CONTENT, publishAt: { lte: now, gt: new Date(now.getTime() - UNANNOUNCED_WINDOW_MS) } },
        ],
      },
      select: { id: true, publishAt: true, notifyFollowers: true },
      orderBy: { id: 'asc' },
      take: 200,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const c of due) {
      // Counted only when it actually went online (a held or already-online chapter is not a release).
      if (await releaseChapter(prisma, queue, audience, { chapterId: c.id, publishAt: c.publishAt.toISOString(), notifyFollowers: c.notifyFollowers })) n++;
    }
    if (due.length < 200) return n;
    cursor = due[due.length - 1].id;
  }
}
