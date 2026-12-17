import { ConflictException } from '@nestjs/common';
import { canPublishChapter, chapterPublishBlockers, plancheArt, type PublishBlocker, type PublishChapterRequest } from '@encre-et-plume/shared';
import type { PrismaService } from '../prisma/prisma.service';
import { OPEN_CORRECTION_STATUS, tallyAgainstCurrent, type OpenCorrectionRow } from './open-corrections';
import { rightsStatus } from './rights';

/** What the publish gate reads per board page: stage, files (for `plancheArt`) and the open
 *  corrections on the current version, the same against-current rule the board card counts. */
const PUBLISH_PAGE_SELECT = {
  id: true,
  title: true,
  stage: true,
  assetLinks: { select: { asset: { select: { kind: true, type: true, filename: true, mediaId: true } } } },
  corrections: { where: OPEN_CORRECTION_STATUS, select: { filedAgainstVersion: true, asset: { select: { currentVersion: true } } } },
} as const;

type PublishPageRow = {
  id: string;
  title: string;
  stage: string;
  assetLinks: { asset: { kind: string | null; type: string; filename: string; mediaId: string } }[];
  corrections: OpenCorrectionRow[];
};

/** CS-11: the refusal when a rights-holder has not accepted the agreement in force. */
export const RIGHTS_PENDING_MESSAGE = 'Chaque titulaire des droits doit accepter les droits & licence avant la publication.';

export type PublishOptions = Pick<PublishChapterRequest, 'premium' | 'allowComments' | 'allowOffline' | 'readingVersion' | 'notifyFollowers'>;

/**
 * The publish gate + commit, shared by POST /chapters/:id/publish (a member's click) and the rhythm's
 * automatic next release (no member): the checklist is re-run on the database; if it blocks, nothing is
 * written and the blockers come back. Otherwise, in ONE transaction, the reader planches are rebuilt,
 * the chapter goes `published` (live) or `scheduled`, and the œuvre enters the catalog.
 */
export async function commitChapterPublish(
  prisma: PrismaService,
  chapter: { id: string; workId: string; coverImage: string | null; resume: string | null },
  body: PublishOptions,
  publishAt: Date,
  now: Date,
  live: boolean,
  rhythm?: string,
): Promise<{ blockers: PublishBlocker[] } | { planches: number }> {
  const chapterId = chapter.id;
  const pages = (await prisma.page.findMany({
    where: { chapterId },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    select: PUBLISH_PAGE_SELECT,
  })) as unknown as PublishPageRow[];
  const checked = pages.map((p) => {
    const art = plancheArt(p.assetLinks.map((l) => l.asset));
    return { page: p, art, stage: p.stage, openCorrectionCount: tallyAgainstCurrent(p.corrections), hasArt: art !== null };
  });
  const blockers = chapterPublishBlockers({ pages: checked, coverImage: chapter.coverImage, resume: chapter.resume });
  // CS-11: a shared work publishes only once every current member accepted the rights & licence in force.
  if ((await rightsStatus(prisma, chapter.workId)).pending.length > 0) blockers.push('droits');
  if (!canPublishChapter(blockers, body.readingVersion, pages.length)) return { blockers };

  // The reader keeps the media KEY (private asset → signed at read time by DR-4, public → its URL).
  const media = (await prisma.media.findMany({
    where: { id: { in: checked.map((c) => c.art!.mediaId) } },
    select: { id: true, bucketKey: true, variants: true },
  })) as unknown as { id: string; bucketKey: string; variants: Record<string, string> | null }[];
  const imageOf = new Map(media.map((m) => [m.id, m.variants?.['web'] ?? m.variants?.['orig'] ?? m.bucketKey]));

  await prisma.$transaction(async (tx) => {
    // CS-16: lock the live project row so a concurrent « Supprimer le projet » cannot slip between its read of
    // the chapters it takes offline and our commit; once that delete has committed the row no longer matches.
    const lockedProject = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Project" WHERE "workId" = ${chapter.workId}::uuid AND "deletedAt" IS NULL FOR UPDATE`;
    if (lockedProject.length === 0) throw new ConflictException('Ce projet a été supprimé.');
    // A delete holding the same lock may have committed first: then there is nothing left to publish.
    if (!(await tx.chapter.findUnique({ where: { id: chapterId }, select: { id: true } }))) throw new ConflictException('Ce chapitre a été supprimé.');
    // CS-11: the rights gate, read again INSIDE the transaction. The Work row is share-locked, so a terms change or a
    // consent (which lock it for update in syncRightsOptOuts) cannot slip between this read and the commit.
    await tx.$queryRaw`SELECT "id" FROM "Work" WHERE "id" = ${chapter.workId}::uuid FOR SHARE`;
    if ((await rightsStatus(tx, chapter.workId)).pending.length > 0) {
      throw new ConflictException({ statusCode: 409, message: RIGHTS_PENDING_MESSAGE, blockers: ['droits'] });
    }
    await tx.planche.deleteMany({ where: { chapterId } });
    await tx.planche.createMany({
      data: checked.map((c, i) => ({
        workId: chapter.workId,
        chapterId,
        image: imageOf.get(c.art!.mediaId) ?? null,
        caption: c.page.title,
        order: i,
      })),
    });
    await tx.chapter.update({
      where: { id: chapterId },
      data: {
        status: live ? 'published' : 'scheduled',
        publishAt,
        premium: Boolean(body.premium),
        allowComments: Boolean(body.allowComments),
        allowOffline: Boolean(body.allowOffline),
        readingVersion: Boolean(body.readingVersion),
        notifyFollowers: Boolean(body.notifyFollowers),
        rightsHeldAt: null, // CS-11: a re-publish passed the gate above
        announcedAt: null,
        announceDoneAt: null,
        ...(live ? { onlineAt: now } : {}), // PUB-1: the real go-live (a scheduled one gets it when it goes out)
      },
    });
    if (live) await tx.chapter.updateMany({ where: { id: chapterId, firstPublishedAt: null }, data: { firstPublishedAt: now } });
    if (rhythm) await tx.project.updateMany({ where: { workId: chapter.workId }, data: { rhythm } });
    // A republish after an unpublish keeps the œuvre's first publication date (its catalogue order), never re-stamps it.
    const first = await tx.chapter.aggregate({ where: { workId: chapter.workId, firstPublishedAt: { not: null } }, _min: { firstPublishedAt: true } });
    await tx.work.updateMany({ where: { id: chapter.workId, publishedAt: null }, data: { publishedAt: first._min.firstPublishedAt ?? now } });
    // CS-14: a one-shot is Terminé as soon as it is online.
    await tx.work.updateMany({ where: { id: chapter.workId, format: 'One-shot', complete: false }, data: { complete: true } });
  });
  return { planches: checked.length };
}
