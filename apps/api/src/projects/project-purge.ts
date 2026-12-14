import { ConflictException, Logger } from '@nestjs/common';
import { PROJECT_DELETION_GRACE_DAYS } from '@encre-et-plume/shared';
import type { PrismaService } from '../prisma/prisma.service';
import type { MediaService } from '../media/media.service';
import type { ProjectDeletionService } from './project-deletion.service';
import { SWEEP_PAGE, afterCursor, sweepPaged } from '../maintenance/sweep';

const DAY_MS = 24 * 60 * 60 * 1000;
const logger = new Logger('ProjectPurge');

/**
 * CS-16 purge, run by the nightly maintenance sweep (off the request path): hard-deletes projects
 * soft-deleted longer than the grace window, with the data the PROJECT owns (cards and their
 * children, files and versions and scenario documents via cascade, labels, invitations, calls and
 * applications; the group history is kept). The Work is deliberately kept: its credits (`WorkCreator`), earnings and
 * chapters are the record of what happened, and a deleted project never rewrites it.
 * Blobs are removed after the commit, best effort, except any file a reader planche still displays.
 * @returns how many projects were purged.
 */
export async function purgeDeletedProjects(
  prisma: PrismaService,
  media: Pick<MediaService, 'deleteMediaById'>,
  now = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - PROJECT_DELETION_GRACE_DAYS * DAY_MS);
  return sweepPaged<{ id: string; workId: string }>(
    (cursor) =>
      prisma.project.findMany({
        where: { deletedAt: { lt: cutoff }, ...afterCursor(cursor) },
        take: SWEEP_PAGE,
        orderBy: { id: 'asc' },
        select: { id: true, workId: true },
      }),
    async (rows) => {
      let purged = 0;
      for (const row of rows) purged += await purgeOne(prisma, media, row, cutoff);
      return purged;
    },
  );
}

/**
 * F-14 erasure: « sole-owned unpublished projects are deleted ». A project the erased account owns where
 * nobody else holds a credit, retired ones included (CS-10: a project with other members stays theirs), and
 * that never earned anything (money is the record of what happened) goes through the CS-16 path: the
 * leader's delete (the same offline guard: no published or scheduled chapter, no parked publication; the
 * stamp and the group history), then the purge at once with its private files, as nobody is left to
 * restore it, and its chat when the person is alone in it. A refused delete (409: online) leaves the project
 * as it is. Any other failure propagates so
 * the erasure job retries (it runs before the tombstone, so a retry redoes it).
 * @returns how many projects were purged.
 */
export async function deleteSoleProjects(
  prisma: PrismaService,
  media: Pick<MediaService, 'deleteMediaById'>,
  deletion: Pick<ProjectDeletionService, 'remove'>,
  accountId: string,
): Promise<number> {
  const projects = await prisma.project.findMany({
    where: { ownerId: accountId, slug: { not: null }, work: { creators: { every: { accountId } } } },
    select: { id: true, slug: true, workId: true },
  });
  if (projects.length === 0) return 0;
  const earned = new Set(
    (await prisma.earning.findMany({ where: { scope: 'project', scopeId: { in: projects.map((p) => p.workId) } }, select: { scopeId: true } })).map((e) => e.scopeId),
  );
  let purged = 0;
  for (const p of projects) {
    if (earned.has(p.workId)) continue;
    try {
      await deletion.remove(accountId, p.slug!);
    } catch (e) {
      if (e instanceof ConflictException) continue; // online: it stays
      throw e;
    }
    if (!(await purgeOne(prisma, media, p, new Date(Date.now() + 1)))) continue; // the fresh stamp is past this cutoff
    // CS-8: the project chat is not part of the CS-16 purge (no relation). Alone in it, its messages are the
    // person's own: it goes too, and its attachments, now unreferenced, fall to the personal media step.
    await prisma.conversation.deleteMany({ where: { projectId: p.id, participants: { every: { accountId } } } });
    await dropDraftWork(prisma, media, p.workId, accountId);
    purged += 1;
  }
  return purged;
}

/**
 * F-14 ruling (2026-12-15): the purge keeps the Work (credits, earnings, chapters are the record), but a Work
 * the erased person alone created and that was NEVER published has no record to keep: its draft chapters,
 * its planches and the private files those planches show were owned by the tombstone and reachable by
 * nobody. Never published = no `publishedAt`, every chapter still a never-announced draft, no reader
 * progress; the project delete already refused a parked publication and the caller already skipped any
 * earning. Anything else is left exactly as the CS-16 purge left it (a published Work is never touched).
 * The Work row goes too (with the erased person's credit on it: a never-public credit attributes nothing)
 * unless something else still references it (a favorite, a review, a pick...): the delete is then rolled
 * back whole and the row, with its credit, stays. Blobs go after the commit, best effort, only the erased
 * person's own files.
 */
async function dropDraftWork(prisma: PrismaService, media: Pick<MediaService, 'deleteMediaById'>, workId: string, accountId: string): Promise<void> {
  const work = await prisma.work.findUnique({
    where: { id: workId },
    select: {
      publishedAt: true,
      coverImage: true,
      creators: { select: { accountId: true } },
      chapters: { select: { status: true, announcedAt: true, coverImage: true } },
    },
  });
  if (!work || work.publishedAt || work.creators.some((c) => c.accountId !== accountId)) return;
  if (work.chapters.some((c) => c.status !== 'draft' || c.announcedAt)) return;
  if ((await prisma.readingProgress.count({ where: { workId } })) > 0) return;

  const shown = (await prisma.planche.findMany({ where: { workId }, select: { image: true } })).map((p) => p.image);
  const keys = [...shown, work.coverImage, ...work.chapters.map((c) => c.coverImage)].filter((k): k is string => !!k);
  const owned = keys.length
    ? await prisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Media" WHERE "ownerId" = ${accountId}::uuid
          AND ("bucketKey" = ANY(${keys}) OR variants->>'web' = ANY(${keys}) OR variants->>'orig' = ANY(${keys}))`
    : [];

  await prisma.$transaction([
    prisma.planche.deleteMany({ where: { workId } }),
    prisma.chapter.deleteMany({ where: { workId } }),
  ]);
  await prisma.$transaction([prisma.workCreator.deleteMany({ where: { workId } }), prisma.work.delete({ where: { id: workId } })]).catch((e: { code?: string }) => {
    if (e.code !== 'P2003') throw e; // referenced elsewhere: the Work (and its credit) stays
  });
  for (const m of owned) await media.deleteMediaById(m.id).catch((e: Error) => logger.error(`erasure: blob ${m.id} of work ${workId} not deleted: ${e.message}`));
}

async function purgeOne(prisma: PrismaService, media: Pick<MediaService, 'deleteMediaById'>, { id, workId }: { id: string; workId: string }, cutoff: Date): Promise<number> {
  const assets = await prisma.asset.findMany({ where: { projectId: id }, select: { mediaId: true, versions: { select: { mediaId: true } } } });
  const mediaIds = [...new Set(assets.flatMap((a) => [a.mediaId, ...a.versions.map((v) => v.mediaId)]))];
  const rows = await prisma.media.findMany({ where: { id: { in: mediaIds } }, select: { id: true, bucketKey: true, variants: true } });
  const keysOf = (m: { bucketKey: string; variants: unknown }) => [m.bucketKey, ...Object.values((m.variants ?? {}) as Record<string, string>)].filter(Boolean);
  const shown = new Set(
    (await prisma.planche.findMany({ where: { image: { in: rows.flatMap(keysOf) } }, select: { image: true } })).map((p) => p.image),
  );
  const doomed = mediaIds.filter((mid) => {
    const m = rows.find((r) => r.id === mid);
    return !m || !keysOf(m).some((k) => shown.has(k));
  });

  const done = await prisma.$transaction(async (tx) => {
    // Re-check inside the transaction: a leader may have restored it since the scan.
    if (!(await tx.project.findFirst({ where: { id, deletedAt: { lt: cutoff } }, select: { id: true } }))) return false;
    // …and that it is still offline: a chapter published since the delete must never lose its project's files.
    const work = await tx.work.findUnique({
      where: { id: workId },
      select: { publishedAt: true, chapters: { where: { status: { in: ['published', 'scheduled'] } }, select: { id: true }, take: 1 } },
    });
    if (work?.publishedAt || (work?.chapters.length ?? 0) > 0) {
      logger.warn(`purge skipped for project ${id}: the work is online`);
      return false;
    }
    await tx.invitation.deleteMany({ where: { projectId: id } });
    await tx.projectCall.deleteMany({ where: { projectId: id } }); // applications + call assets cascade
    await tx.page.deleteMany({ where: { projectId: id } }); // card labels, comments, corrections cascade
    await tx.project.delete({ where: { id } }); // assets (+ versions, scenario docs) and labels cascade; group history is kept (projectId set null)
    return true;
  });
  if (!done) return 0;
  for (const mid of doomed) {
    await media.deleteMediaById(mid).catch((e: Error) => logger.error(`purge: blob ${mid} of project ${id} not deleted: ${e.message}`));
  }
  return 1;
}
