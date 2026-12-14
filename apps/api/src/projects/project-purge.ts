import { PROJECT_DELETION_GRACE_DAYS } from '@encre-et-plume/shared';
import type { PrismaService } from '../prisma/prisma.service';
import type { MediaService } from '../media/media.service';
import { SWEEP_PAGE, afterCursor, sweepPaged } from '../maintenance/sweep';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * CS-16 purge, run by the nightly maintenance sweep (off the request path): hard-deletes projects
 * soft-deleted longer than the grace window, with the data the PROJECT owns (cards and their
 * children, files and versions and scenario documents via cascade, labels, group history, invitations,
 * calls and applications). The Work is deliberately kept: its credits (`WorkCreator`), earnings and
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
  return sweepPaged<{ id: string }>(
    (cursor) =>
      prisma.project.findMany({
        where: { deletedAt: { lt: cutoff }, ...afterCursor(cursor) },
        take: SWEEP_PAGE,
        orderBy: { id: 'asc' },
        select: { id: true },
      }),
    async (rows) => {
      let purged = 0;
      for (const { id } of rows) purged += await purgeOne(prisma, media, id, cutoff);
      return purged;
    },
  );
}

async function purgeOne(prisma: PrismaService, media: Pick<MediaService, 'deleteMediaById'>, id: string, cutoff: Date): Promise<number> {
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
    await tx.invitation.deleteMany({ where: { projectId: id } });
    await tx.projectCall.deleteMany({ where: { projectId: id } }); // applications + call assets cascade
    await tx.page.deleteMany({ where: { projectId: id } }); // card labels, comments, corrections cascade
    await tx.project.delete({ where: { id } }); // assets (+ versions, scenario docs), labels, group history cascade
    return true;
  });
  if (!done) return 0;
  for (const mid of doomed) await media.deleteMediaById(mid).catch(() => {});
  return 1;
}
