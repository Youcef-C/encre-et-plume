// CS-12 « Dupliquer » — a PRIVATE SOLO DRAFT for the member who asks, run by the `project-jobs` worker (bytes are
// copied inside the object store, never through the API). The minimal behaviour compatible with consent
// (CLAUDE.md « a membership change affects the future », the droit de paternité): nobody else's work, name or
// membership travels. Copied: the structure (the œuvre's type and genre, the chapters, the planche titles and slots,
// the double-page tag; stages reset to the start) and ONLY the files whose current version the asker authored, as
// theirs; a scenario (file and draft) only from a project nobody else has ever been on (see `onlyEverTheirs`). Not copied: other members' files and texts (synopsis, résumés, descriptions), the
// group (one credit: the asker, 100 %), the thread's members, history, money, publications. Nobody is notified:
// nothing of theirs moved.
import { uuidv7 } from '../prisma/uuid.util';
import type { PrismaService } from '../prisma/prisma.service';
import type { S3StorageService } from '../media/s3-storage.service';
import { snapshotSplit } from '../payments/ledger';
import { createProjectConversation } from './project-conversation';
import { compactDocument } from './scenario-compaction';
import { uniqueProjectAndWorkSlug } from './projects.service';

type Source = {
  id: string;
  ownerId: string;
  slug: string | null;
  title: string;
  kind: string;
  genre: string | null;
  workId: string;
  work: { genre: string; themes: string[]; format: string; language: string; audienceRating: string; creators: { accountId: string; role: string }[] };
  pages: { id: string; chapterId: string; title: string; kind: string; fileTags: string[]; position: number; linkedFileIds: string[] }[];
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
    scenarioDoc: { id: string; ydocState: Uint8Array; contentJson: unknown; template: string; contributorIds: string[] } | null;
  }[];
};
type MediaRow = { id: string; ownerId: string; kind: string; bucketKey: string; contentType: string; size: number; width: number | null; height: number | null; variants: Record<string, string> | null };

export interface DuplicateDeps {
  prisma: PrismaService;
  s3: Pick<S3StorageService, 'copyObject' | 'deleteObject'>;
}

/** True when nobody but `actorId` has ever been on the project: no other credit (retired included), no group event
 *  about anyone else, no accepted invitation of anyone else, no file version by anyone else. */
async function onlyEverTheirs(prisma: PrismaService, project: { id: string; workId: string }, actorId: string): Promise<boolean> {
  const counts = await Promise.all([
    prisma.workCreator.count({ where: { workId: project.workId, accountId: { not: actorId } } }),
    prisma.groupEvent.count({
      where: { AND: [{ OR: [{ projectId: project.id }, { workId: project.workId }] }, { OR: [{ actorId: { not: actorId } }, { subjectId: { not: actorId } }] }] },
    }),
    prisma.invitation.count({ where: { projectId: project.id, status: 'accepted', OR: [{ toUserId: { not: actorId } }, { fromUserId: { not: actorId } }] } }),
    prisma.assetVersion.count({ where: { asset: { projectId: project.id }, authorId: { not: actorId } } }),
  ]);
  return counts.every((n) => n === 0);
}

/** @returns the copy. The job row turns `ready` in the copy's own transaction: a retry never makes a second one. */
export async function duplicateProject(
  deps: DuplicateDeps,
  sourceId: string,
  actorId: string,
  jobId: string,
): Promise<{ projectId: string; slug: string; title: string }> {
  const { prisma, s3 } = deps;
  const source = (await prisma.project.findUnique({
    where: { id: sourceId },
    include: {
      // Credits are read only to give the asker their own craft on the copy.
      work: { select: { genre: true, themes: true, format: true, language: true, audienceRating: true, creators: { where: { accountId: actorId }, select: { accountId: true, role: true } } } },
      pages: { select: { id: true, chapterId: true, title: true, kind: true, fileTags: true, position: true, linkedFileIds: true } },
      assets: { include: { pageLinks: { select: { pageId: true } }, scenarioDoc: { select: { id: true, ydocState: true, contentJson: true, template: true, contributorIds: true } } } },
    },
  })) as unknown as Source | null;
  if (!source) throw new Error(`duplicate: project ${sourceId} not found`);

  // The asker's files: those whose CURRENT version they authored.
  const heads = source.assets.length
    ? await prisma.assetVersion.findMany({ where: { OR: source.assets.map((a) => ({ assetId: a.id, version: a.currentVersion })) }, select: { assetId: true, authorId: true } })
    : [];
  const mine = new Set(heads.filter((h) => h.authorId === actorId).map((h) => h.assetId));
  // A scenario travels only from a project nobody else has EVER been on: the asker owns it, and its past holds no
  // other credit (retired included), no group event about anyone else, no accepted invitation, no file version by
  // someone else. The contributor record must also name nobody else. (The record alone is not enough: it starts
  // with this feature, and compaction folds in updates without authors.)
  const isScenario = (a: Source['assets'][number]) => !!a.scenarioDoc || a.kind === 'scenario' || a.type === 'scenario';
  const scenariosOfMine = source.assets.filter((a) => mine.has(a.id) && isScenario(a));
  const neverShared =
    scenariosOfMine.length > 0 && source.ownerId === actorId && (await onlyEverTheirs(prisma, { id: source.id, workId: source.workId }, actorId));
  const solo = (a: Source['assets'][number]) => neverShared && (a.scenarioDoc?.contributorIds ?? []).every((id) => id === actorId);
  const own = source.assets.filter((a) => mine.has(a.id) && (!isScenario(a) || solo(a)));
  const sharedScenarioLeft = scenariosOfMine.some((a) => !solo(a));
  for (const a of own) if (a.scenarioDoc) await compactDocument(prisma as never, a.scenarioDoc.id); // fold the live Yjs log in first
  const docs = own.some((a) => a.scenarioDoc)
    ? new Map(
        (await prisma.scenarioDocument.findMany({ where: { id: { in: own.filter((a) => a.scenarioDoc).map((a) => a.scenarioDoc!.id) } }, select: { id: true, ydocState: true } })).map((d) => [
          d.id,
          d.ydocState,
        ]),
      )
    : new Map<string, Uint8Array>();
  const [chapters, media] = await Promise.all([
    prisma.chapter.findMany({ where: { workId: source.workId }, orderBy: { number: 'asc' }, select: { id: true, number: true, title: true, targetPages: true, hasCover: true, targetChars: true } }),
    own.length ? (prisma.media.findMany({ where: { id: { in: own.map((a) => a.mediaId) } } }) as unknown as Promise<MediaRow[]>) : Promise.resolve([] as MediaRow[]),
  ]);

  const title = `${source.title} (copie)`;
  const slug = await uniqueProjectAndWorkSlug(prisma, `${source.slug ?? 'projet'}-copie`);
  const workId = uuidv7();
  const projectId = uuidv7();
  const chapterIds = new Map(chapters.map((c) => [c.id, uuidv7()]));
  const pageIds = new Map(source.pages.map((p) => [p.id, uuidv7()]));
  const mediaById = new Map(media.map((m) => [m.id, m]));

  // The bytes first (outside the transaction: copies are slow); each copied key is undone if the commit fails.
  const copied: string[] = [];
  const newMedia: Record<string, unknown>[] = [];
  const mediaIdOf = new Map<string, string>();
  try {
    for (const a of own) {
      const m = mediaById.get(a.mediaId);
      if (!m || mediaIdOf.has(m.id)) continue;
      const id = uuidv7();
      const from = `${m.kind}/${m.ownerId}/${m.id}`;
      const to = `${m.kind}/${actorId}/${id}`;
      const rekey = (key: string) => (key.startsWith(from) ? to + key.slice(from.length) : null);
      const bucketKey = rekey(m.bucketKey);
      if (!bucketKey) continue;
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

    const assets = own.filter((a) => mediaIdOf.has(a.mediaId));
    const assetIds = new Map(assets.map((a) => [a.id, uuidv7()]));
    const role = source.work.creators.find((c) => c.accountId === actorId)?.role ?? 'scenariste';
    await prisma.$transaction(
      async (tx) => {
        const w = source.work;
        await tx.work.create({
          data: { id: workId, slug, title, genre: w.genre, themes: w.themes, format: w.format, language: w.language, audienceRating: w.audienceRating, publishedAt: null },
        });
        await tx.workCreator.create({ data: { workId, accountId: actorId, role, order: 0, groupRole: 'leader', sharePct: 100 } });
        await snapshotSplit(tx as never, 'project', workId);
        await tx.project.create({ data: { id: projectId, ownerId: actorId, title, slug, workId, kind: source.kind, genre: source.genre, visibility: 'prive' } });
        await createProjectConversation(tx as never, { id: projectId, title, ownerId: actorId });
        await tx.chapter.createMany({ data: chapters.map((c) => ({ ...c, id: chapterIds.get(c.id)!, workId, status: 'draft' as const, stage: 'plan' })) });
        if (newMedia.length) await tx.media.createMany({ data: newMedia as never });
        if (assets.length) {
          await tx.asset.createMany({
            data: assets.map((a) => ({
              id: assetIds.get(a.id)!, projectId, type: a.type as never, kind: a.kind, filename: a.filename,
              chapterId: a.chapterId ? (chapterIds.get(a.chapterId) ?? null) : null, currentVersion: 1, lastVersion: 1, size: a.size, mediaId: mediaIdOf.get(a.mediaId)!,
            })),
          });
          await tx.assetVersion.createMany({
            data: assets.map((a) => ({ assetId: assetIds.get(a.id)!, version: 1, mediaId: mediaIdOf.get(a.mediaId)!, size: a.size, authorId: actorId })),
          });
        }
        const pages = source.pages.filter((p) => chapterIds.has(p.chapterId));
        if (pages.length) {
          await tx.page.createMany({
            data: pages.map((p) => ({
              id: pageIds.get(p.id)!, projectId, chapterId: chapterIds.get(p.chapterId)!, title: p.title, stage: 'scenario' as never, kind: p.kind,
              fileTags: p.fileTags.filter((t) => t === 'double'), position: p.position, createdById: actorId,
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
              assetId: assetIds.get(a.id)!, ydocState: Buffer.from(docs.get(a.scenarioDoc!.id) ?? a.scenarioDoc!.ydocState), contentJson: a.scenarioDoc!.contentJson as never,
              template: a.scenarioDoc!.template, versionedAt: new Date(), contributorIds: [actorId],
            })),
          });
        }
        await tx.projectJob.update({
          where: { id: jobId },
          data: { status: 'ready', resultProjectId: projectId, readyAt: new Date(), error: null, note: sharedScenarioLeft ? 'Le scénario partagé n’est pas copié.' : null },
        });
      },
      { timeout: 60_000 },
    );
    return { projectId, slug, title };
  } catch (err) {
    for (const key of copied) await s3.deleteObject(key).catch(() => undefined);
    throw err;
  }
}
