// CS-12 « Dupliquer » — a copy of a project, run by the `project-jobs` worker (the bytes are copied inside the
// object store, never through the API). The copy is the SAME group's project (CLAUDE.md « a membership change
// affects the future »): every credit is kept as it is (a retired member stays retired and credited), the
// shares are the same, and a publication needs the group's rights agreement again (none is copied). The
// leader who asked owns it; it is private and unpublished. Copied: the œuvre's sheet, the chapters (drafts),
// the planche cards, each file's CURRENT version (its author kept) and the scenario drafts. Not copied:
// history (older versions, comments, corrections, relay), money (soutien, goals), publications.
import { uuidv7 } from '../prisma/uuid.util';
import type { PrismaService } from '../prisma/prisma.service';
import type { S3StorageService } from '../media/s3-storage.service';
import { snapshotSplit } from '../payments/ledger';
import { createProjectConversation, setProjectConversationMember } from './project-conversation';
import { compactDocument } from './scenario-compaction';
import { uniqueProjectAndWorkSlug } from './projects.service';

type Creator = { accountId: string; role: string; order: number; groupRole: string; permissions: string[]; sharePct: number; retiredAt: Date | null };
type Source = {
  id: string;
  slug: string | null;
  title: string;
  kind: string;
  genre: string | null;
  cover: string | null;
  altTitle: string | null;
  rhythm: string | null;
  warnings: string[];
  targetChars: number | null;
  workId: string;
  work: {
    coverImage: string | null;
    genre: string;
    themes: string[];
    format: string;
    language: string;
    audienceRating: string;
    synopsis: string | null;
    hashtags: string[];
    proseExcerpt: string | null;
    creators: Creator[];
  };
  pages: { id: string; chapterId: string; title: string; stage: string; kind: string; fileTags: string[]; position: number; description: string | null; dueDate: Date | null; createdById: string | null; linkedFileIds: string[] }[];
  assets: {
    id: string;
    type: string;
    kind: string | null;
    filename: string;
    chapterId: string | null;
    size: number;
    mediaId: string;
    currentVersion: number;
    pageLinks: { pageId: string }[];
    scenarioDoc: { id: string; ydocState: Uint8Array; contentJson: unknown; template: string } | null;
  }[];
};
type MediaRow = { id: string; ownerId: string; kind: string; bucketKey: string; contentType: string; size: number; width: number | null; height: number | null; variants: Record<string, string> | null };

export interface DuplicateDeps {
  prisma: PrismaService;
  s3: Pick<S3StorageService, 'copyObject' | 'deleteObject'>;
}

/** @returns the copy, and the other current members to tell. The job row turns `ready` in the copy's own
 *  transaction, so a retry after a crash never makes a second copy. */
export async function duplicateProject(
  deps: DuplicateDeps,
  sourceId: string,
  actorId: string,
  jobId: string,
): Promise<{ projectId: string; slug: string; title: string; notify: string[] }> {
  const { prisma, s3 } = deps;
  const CHAPTER_COPY = { id: true, number: true, title: true, resume: true, targetPages: true, hasCover: true, coverImage: true, warnings: true, tags: true, endNote: true, stage: true, targetChars: true, prose: true } as const;

  const docs = await prisma.scenarioDocument.findMany({ where: { asset: { projectId: sourceId } }, select: { id: true } });
  for (const d of docs) await compactDocument(prisma as never, d.id); // fold the live Yjs log in before copying
  const source = (await prisma.project.findUnique({
    where: { id: sourceId },
    include: {
      work: { include: { creators: { select: { accountId: true, role: true, order: true, groupRole: true, permissions: true, sharePct: true, retiredAt: true } } } },
      pages: { select: { id: true, chapterId: true, title: true, stage: true, kind: true, fileTags: true, position: true, description: true, dueDate: true, createdById: true, linkedFileIds: true } },
      assets: { include: { pageLinks: { select: { pageId: true } }, scenarioDoc: { select: { id: true, ydocState: true, contentJson: true, template: true } } } },
    },
  })) as unknown as Source | null;
  if (!source) throw new Error(`duplicate: project ${sourceId} not found`);
  const [chapters, heads, media] = await Promise.all([
    prisma.chapter.findMany({ where: { workId: source.workId }, orderBy: { number: 'asc' }, select: CHAPTER_COPY }),
    source.assets.length
      ? prisma.assetVersion.findMany({ where: { OR: source.assets.map((a) => ({ assetId: a.id, version: a.currentVersion })) }, select: { assetId: true, authorId: true, note: true } })
      : Promise.resolve([]),
    source.assets.length
      ? (prisma.media.findMany({ where: { id: { in: source.assets.map((a) => a.mediaId) } } }) as unknown as Promise<MediaRow[]>)
      : Promise.resolve([] as MediaRow[]),
  ]);

  const title = `${source.title} (copie)`;
  const slug = await uniqueProjectAndWorkSlug(prisma, `${source.slug ?? 'projet'}-copie`);
  const workId = uuidv7();
  const projectId = uuidv7();
  const chapterIds = new Map(chapters.map((c) => [c.id, uuidv7()]));
  const pageIds = new Map(source.pages.map((p) => [p.id, uuidv7()]));
  const headOf = new Map(heads.map((h) => [h.assetId, h]));
  const mediaById = new Map(media.map((m) => [m.id, m]));

  // The bytes first (outside the transaction: copies are slow); each copied key is undone if the commit fails.
  const copied: string[] = [];
  const newMedia: Record<string, unknown>[] = [];
  const mediaIdOf = new Map<string, string>();
  try {
    for (const a of source.assets) {
      const m = mediaById.get(a.mediaId);
      if (!m || mediaIdOf.has(m.id)) continue;
      const id = uuidv7();
      const from = `${m.kind}/${m.ownerId}/${m.id}`;
      const to = `${m.kind}/${actorId}/${id}`;
      const rekey = (key: string) => (key.startsWith(from) ? to + key.slice(from.length) : null);
      const bucketKey = rekey(m.bucketKey)!;
      await s3.copyObject(m.bucketKey, bucketKey);
      copied.push(bucketKey);
      const variants: Record<string, string> = {};
      for (const [name, key] of Object.entries(m.variants ?? {})) {
        const next = rekey(key);
        if (!next) continue; // a key outside this media's prefix is not ours to copy
        if (key !== m.bucketKey) {
          await s3.copyObject(key, next);
          copied.push(next);
        }
        variants[name] = next;
      }
      mediaIdOf.set(m.id, id);
      const { kind, contentType, size, width, height } = m;
      newMedia.push({ id, ownerId: actorId, kind, bucketKey, contentType, size, width, height, variants, status: 'ready', visibility: 'private' });
    }

    const assets = source.assets.filter((a) => mediaIdOf.has(a.mediaId));
    const assetIds = new Map(assets.map((a) => [a.id, uuidv7()]));
    const current = source.work.creators.filter((c) => !c.retiredAt && c.accountId !== actorId).map((c) => c.accountId);
    await prisma.$transaction(
      async (tx) => {
        const w = source.work;
        await tx.work.create({
          data: {
            id: workId, slug, title, coverImage: w.coverImage, genre: w.genre, themes: w.themes, format: w.format, language: w.language,
            audienceRating: w.audienceRating, synopsis: w.synopsis, hashtags: w.hashtags, proseExcerpt: w.proseExcerpt, publishedAt: null,
          },
        });
        await tx.workCreator.createMany({ data: w.creators.map((c) => ({ ...c, workId })) });
        await snapshotSplit(tx as never, 'project', workId);
        await tx.project.create({
          data: {
            id: projectId, ownerId: actorId, title, slug, workId, kind: source.kind, genre: source.genre, cover: source.cover, visibility: 'prive',
            altTitle: source.altTitle, rhythm: source.rhythm, warnings: source.warnings, targetChars: source.targetChars,
          },
        });
        await createProjectConversation(tx as never, { id: projectId, title, ownerId: actorId });
        for (const accountId of current) await setProjectConversationMember(tx as never, projectId, accountId, 'add');
        await tx.chapter.createMany({ data: chapters.map((c) => ({ ...c, id: chapterIds.get(c.id)!, workId, status: 'draft' as const })) });
        if (newMedia.length) await tx.media.createMany({ data: newMedia as never });
        if (assets.length) {
          await tx.asset.createMany({
            data: assets.map((a) => ({
              id: assetIds.get(a.id)!, projectId, type: a.type as never, kind: a.kind, filename: a.filename,
              chapterId: a.chapterId ? (chapterIds.get(a.chapterId) ?? null) : null, currentVersion: 1, lastVersion: 1, size: a.size, mediaId: mediaIdOf.get(a.mediaId)!,
            })),
          });
          await tx.assetVersion.createMany({
            data: assets.map((a) => ({
              assetId: assetIds.get(a.id)!, version: 1, mediaId: mediaIdOf.get(a.mediaId)!, size: a.size,
              authorId: headOf.get(a.id)?.authorId ?? actorId, note: headOf.get(a.id)?.note ?? null,
            })),
          });
        }
        const pages = source.pages.filter((p) => chapterIds.has(p.chapterId));
        if (pages.length) {
          await tx.page.createMany({
            data: pages.map((p) => ({
              id: pageIds.get(p.id)!, projectId, chapterId: chapterIds.get(p.chapterId)!, title: p.title, stage: p.stage as never, kind: p.kind,
              fileTags: p.fileTags, position: p.position, description: p.description, dueDate: p.dueDate, createdById: p.createdById,
              linkedFileIds: p.linkedFileIds.map((id) => assetIds.get(id)).filter((id): id is string => !!id),
            })),
          });
        }
        const links = assets.flatMap((a) => a.pageLinks.filter((l) => pageIds.has(l.pageId)).map((l) => ({ assetId: assetIds.get(a.id)!, pageId: pageIds.get(l.pageId)! })));
        if (links.length) await tx.assetPageLink.createMany({ data: links });
        const scenarios = assets.filter((a) => a.scenarioDoc);
        if (scenarios.length) {
          await tx.scenarioDocument.createMany({
            data: scenarios.map((a) => ({
              assetId: assetIds.get(a.id)!, ydocState: Buffer.from(a.scenarioDoc!.ydocState), contentJson: a.scenarioDoc!.contentJson as never,
              template: a.scenarioDoc!.template, versionedAt: new Date(),
            })),
          });
        }
        await tx.projectJob.update({ where: { id: jobId }, data: { status: 'ready', resultProjectId: projectId, readyAt: new Date(), error: null } });
      },
      { timeout: 60_000 },
    );
    return { projectId, slug, title, notify: current };
  } catch (err) {
    for (const key of copied) await s3.deleteObject(key).catch(() => undefined);
    throw err;
  }
}
