import { Logger } from '@nestjs/common';
import { PROJECT_DELETION_GRACE_DAYS } from '@encre-et-plume/shared';
import type { PrismaService } from '../prisma/prisma.service';
import type { MediaService } from '../media/media.service';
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
