import { Prisma } from '@prisma/client';
import { BadRequestException, Logger } from '@nestjs/common';
import { PROJECT_DELETION_GRACE_DAYS } from '@encre-et-plume/shared';
import type { PrismaService } from '../prisma/prisma.service';
import type { MediaService } from '../media/media.service';
import type { ProjectDeletionService } from './project-deletion.service';
import { SWEEP_PAGE, afterCursor, sweepPaged } from '../maintenance/sweep';

// An article (AD-8) stores CDN URLs (cover; inline images in its markdown body): a media key is a substring of them.
const ARTICLE_SHOWS = Prisma.sql`strpos(ar."coverImage", m."bucketKey") > 0 OR strpos(ar.body, m."bucketKey") > 0
  OR strpos(ar."coverImage", m.variants->>'web') > 0 OR strpos(ar.body, m.variants->>'web') > 0
  OR strpos(ar."coverImage", m.variants->>'orig') > 0 OR strpos(ar.body, m.variants->>'orig') > 0`;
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
 * leader's delete (the stamp and the group history) WITHOUT the readers acknowledgement, so a project with a
 * published or scheduled chapter is refused (400) and stays as it is: an erasure never takes chapters away
 * from readers. Then the purge at once with its private files (nobody is left to wait for), and its chat
 * when the person is alone in it. Any other failure propagates so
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
    select: { id: true, slug: true, title: true, workId: true },
  });
  const earned = new Set(
    projects.length === 0 ? [] : (await prisma.earning.findMany({ where: { scope: 'project', scopeId: { in: projects.map((p) => p.workId) } }, select: { scopeId: true } })).map((e) => e.scopeId),
  );
  let purged = 0;
  for (const p of projects) {
    if (earned.has(p.workId)) continue;
    try {
      await deletion.remove(accountId, p.slug!, { title: p.title });
    } catch (e) {
      if (e instanceof BadRequestException) continue; // online, not acknowledged: it stays
      throw e;
    }
    if (!(await purgeOne(prisma, media, p, new Date(Date.now() + 1)))) continue; // the fresh stamp is past this cutoff
    // CS-8: the project chat is not part of the CS-16 purge (no relation). Alone in it, its messages are the
    // person's own: it goes too, and its attachments, now unreferenced, fall to the personal media step.
    await prisma.conversation.deleteMany({ where: { projectId: p.id, participants: { every: { accountId } } } });
    purged += 1;
  }
  await dropDraftWorks(prisma, media, accountId);
  return purged;
}

/**
 * F-14 ruling (2026-12-15): the purge keeps the Work (credits, earnings, chapters are the record), but a Work
 * the erased person alone created and that was NEVER published has no record to keep: its draft chapters,
 * its planches and the private files those planches show were owned by the tombstone and reachable by
 * nobody. Never published = no `publishedAt`, every chapter still a never-announced draft, no reader
 * progress, no earning, no project left (a live or soft-deleted project still owns it). Candidates are
 * selected from the erased person's Works directly, not from the purged project, so a crash between the
 * project hard-delete and this step is redone by the retried erasure. A published Work is never touched.
 * The Work row goes too (with the erased person's credit on it and the group history nobody can read any
 * more: a never-public credit attributes nothing) unless something else still references it (a favorite, a
 * review, a pick...): the delete is then rolled back whole and the row, credit and history stay. Blobs go
 * after the commit, best effort, only the erased person's own files that no other Work, project or
 * illustration still displays (a cover or planche file can be reused: resolveCoverMedia, createAsset).
 * The erasure runs once, so every candidate is paged through in the same run (sweepPaged, by id cursor);
 * an ineligible one is skipped without starving the page.
 */
async function dropDraftWorks(prisma: PrismaService, media: Pick<MediaService, 'deleteMediaById'>, accountId: string): Promise<void> {
  await sweepPaged<DraftWork>(
    (cursor) =>
      prisma.work.findMany({
        where: { publishedAt: null, project: null, creators: { some: { accountId }, every: { accountId } }, ...afterCursor(cursor) },
        take: SWEEP_PAGE,
        orderBy: { id: 'asc' },
        select: { id: true, coverImage: true, chapters: { select: { status: true, announcedAt: true, firstPublishedAt: true, coverImage: true } } },
      }),
    async (works) => {
      const earned = new Set(
        (await prisma.earning.findMany({ where: { scope: 'project', scopeId: { in: works.map((w) => w.id) } }, select: { scopeId: true } })).map((e) => e.scopeId),
      );
      for (const w of works) {
        // PUB-1: an unpublish clears Work.publishedAt; a chapter's first-publication marker still says it was public.
        if (earned.has(w.id) || w.chapters.some((c) => c.status !== 'draft' || c.announcedAt || c.firstPublishedAt)) continue;
        if ((await prisma.readingProgress.count({ where: { workId: w.id } })) > 0) continue;
        await dropDraftWork(prisma, media, w, accountId);
      }
      return 0;
    },
  );
}

type DraftWork = { id: string; coverImage: string | null; chapters: { status?: string; announcedAt?: Date | null; firstPublishedAt?: Date | null; coverImage: string | null }[] };

async function dropDraftWork(
  prisma: PrismaService,
  media: Pick<MediaService, 'deleteMediaById'>,
  work: DraftWork,
  accountId: string,
): Promise<void> {
  const workId = work.id;
  const shown = (await prisma.planche.findMany({ where: { workId }, select: { image: true } })).map((p) => p.image);
  const keys = [...shown, work.coverImage, ...work.chapters.map((c) => c.coverImage)].filter((k): k is string => !!k);
  const owned = keys.length
    ? await prisma.$queryRaw<{ id: string; bucketKey?: string; web?: string | null; orig?: string | null }[]>`
        SELECT m.id, m."bucketKey", m.variants->>'web' AS web, m.variants->>'orig' AS orig FROM "Media" m WHERE m."ownerId" = ${accountId}::uuid
          AND (m."bucketKey" = ANY(${keys}) OR m.variants->>'web' = ANY(${keys}) OR m.variants->>'orig' = ANY(${keys}))
          AND NOT EXISTS (SELECT 1 FROM "Planche" p WHERE p."workId" <> ${workId}::uuid AND p.image IN (m."bucketKey", m.variants->>'web', m.variants->>'orig'))
          AND NOT EXISTS (SELECT 1 FROM "Work" w WHERE w.id <> ${workId}::uuid AND w."coverImage" IN (m."bucketKey", m.variants->>'web', m.variants->>'orig'))
          AND NOT EXISTS (SELECT 1 FROM "Chapter" c WHERE c."workId" <> ${workId}::uuid AND c."coverImage" IN (m."bucketKey", m.variants->>'web', m.variants->>'orig'))
          AND NOT EXISTS (SELECT 1 FROM "Project" pr WHERE pr.cover IN (m."bucketKey", m.variants->>'web', m.variants->>'orig'))
          AND NOT EXISTS (SELECT 1 FROM "Article" ar WHERE ${ARTICLE_SHOWS})
          AND NOT EXISTS (SELECT 1 FROM "Illustration" i WHERE i.image IN (m."bucketKey", m.variants->>'web', m.variants->>'orig'))
          AND NOT EXISTS (SELECT 1 FROM "Asset" a WHERE a."mediaId" = m.id)
          AND NOT EXISTS (SELECT 1 FROM "AssetVersion" v WHERE v."mediaId" = m.id)`
    : [];

  await prisma.$transaction([
    prisma.planche.deleteMany({ where: { workId } }),
    prisma.chapter.deleteMany({ where: { workId } }),
  ]);
  const gone = await prisma
    .$transaction([prisma.groupEvent.deleteMany({ where: { workId } }), prisma.workCreator.deleteMany({ where: { workId } }), prisma.work.delete({ where: { id: workId } })])
    .then(() => true)
    .catch((e: { code?: string }) => {
      if (e.code !== 'P2003') throw e; // referenced elsewhere: the Work (credit and history with it) stays
      return false;
    });
  // A kept Work still shows its own cover: that file stays. (The chapters went either way.)
  const kept = !gone;
  for (const m of owned.filter((m) => !(kept && work.coverImage && [m.bucketKey, m.web, m.orig].includes(work.coverImage)))) await media.deleteMediaById(m.id).catch((e: Error) => logger.error(`erasure: blob ${m.id} of work ${workId} not deleted: ${e.message}`));
}

async function purgeOne(prisma: PrismaService, media: Pick<MediaService, 'deleteMediaById'>, { id, workId }: { id: string; workId: string }, cutoff: Date): Promise<number> {
  const assets = await prisma.asset.findMany({ where: { projectId: id }, select: { mediaId: true, versions: { select: { mediaId: true } } } });
  const mediaIds = [...new Set(assets.flatMap((a) => [a.mediaId, ...a.versions.map((v) => v.mediaId)]))];
  const rows = await prisma.media.findMany({ where: { id: { in: mediaIds } }, select: { id: true, bucketKey: true, variants: true } });
  const keysOf = (m: { bucketKey: string; variants: unknown }) => [m.bucketKey, ...Object.values((m.variants ?? {}) as Record<string, string>)].filter(Boolean);
  const allKeys = rows.flatMap(keysOf);
  const shown = new Set([
    ...(await prisma.planche.findMany({ where: { image: { in: allKeys } }, select: { image: true } })).map((p) => p.image),
    // an article (AD-8) can show any CDN file, as its cover or inline
    ...(allKeys.length
      ? (await prisma.$queryRaw<{ k: string }[]>`SELECT k FROM unnest(${allKeys}::text[]) k WHERE EXISTS (SELECT 1 FROM "Article" ar WHERE strpos(ar."coverImage", k) > 0 OR strpos(ar.body, k) > 0)`).map((r) => r.k)
      : []),
  ]);
  const doomed = mediaIds.filter((mid) => {
    const m = rows.find((r) => r.id === mid);
    return !m || !keysOf(m).some((k) => shown.has(k));
  });

  const done = await prisma.$transaction(async (tx) => {
    // Re-check inside the transaction: the row may have changed since the scan.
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
