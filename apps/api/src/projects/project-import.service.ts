import { BadRequestException, Injectable } from '@nestjs/common';
import { ASSET_KIND_META, PROJECT_IMPORT_MAX_FILES, isPlancheFormat, type ImportProjectRequest, type ProjectJobItem } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { uuidv7 } from '../prisma/uuid.util';
import { ProjectsService } from './projects.service';
import { ProjectJobsService } from './project-jobs.service';
import { ExportRefused } from './project-export';

const PLANCHE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const PLANCHE_NAME = /\.(png|jpe?g|webp)$/i; // `plancheArt` reads the art by extension

type ImportFile = { mediaId: string; filename: string };

/**
 * CS-12 « Importer » (Studio 3A): a new manga project from planche images the person already drew. The images are
 * uploaded first (F-10 presigned, kind `asset`). Nothing is created until everything is checked: the images, the
 * idempotency key, the in-flight cap. Then the CS-1 project, its chapter 1 and the `import` job are written in ONE
 * transaction (a same-key twin losing the unique race rolls all three back), and the job is queued after the
 * commit; the worker (`runImport`) makes the cards and files.
 * A queue outage fails the job and keeps the project: the retry (same key) re-runs THAT job, never a second project.
 */
@Injectable()
export class ProjectImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly projects: ProjectsService,
    private readonly jobs: ProjectJobsService,
  ) {}

  async importProject(accountId: string, body: ImportProjectRequest): Promise<ProjectJobItem> {
    const title = (body.title ?? '').trim();
    if (!title) throw new BadRequestException('Un titre est requis');
    const files = (body.files ?? []).map(({ mediaId, filename }) => ({ mediaId, filename }));
    if (files.length === 0 || files.length > PROJECT_IMPORT_MAX_FILES) {
      throw new BadRequestException(`Choisissez entre 1 et ${PROJECT_IMPORT_MAX_FILES} planches.`);
    }
    await this.assertPlanches(accountId, files);

    const byKey = () =>
      this.prisma.projectJob.findUnique({
        where: { requestedById_idempotencyKey: { requestedById: accountId, idempotencyKey: body.idempotencyKey } },
        select: { id: true, status: true },
      });
    const prior = await byKey();
    if (prior) return this.resume(accountId, prior, files);

    await this.jobs.failSilent(accountId);
    await this.jobs.assertRoom(accountId, 'import');
    let job: { id: string } | null = null;
    try {
      await this.projects.create(accountId, { type: 'manga', title }, async (tx, created) => {
        const chapter = await tx.chapter.create({
          data: { workId: created.workId, number: 1, title: 'Chapitre 1', targetPages: files.length, status: 'draft' },
          select: { id: true },
        });
        job = await tx.projectJob.create({
          data: {
            projectId: created.projectId, resultProjectId: created.projectId, chapterId: chapter.id, requestedById: accountId,
            format: 'import', input: { files }, idempotencyKey: body.idempotencyKey, heartbeatAt: new Date(),
          },
        });
      });
    } catch (e) {
      // A same-key request committed first: this one's project, chapter and job were all rolled back.
      const twin = (e as { code?: string }).code === 'P2002' ? await byKey() : null;
      if (twin) return this.jobs.get(accountId, twin.id);
      throw e;
    }
    return this.jobs.dispatch(accountId, job!, 'imports');
  }

  /** The same key again: a job pending or ready is returned; a FAILED one (queue outage, worker failure) runs again
   *  on its own project with the files sent now (the worker skips the planches already made). */
  private async resume(accountId: string, prior: { id: string; status: string }, files: { mediaId: string; filename: string }[]): Promise<ProjectJobItem> {
    if (prior.status !== 'failed') return this.jobs.get(accountId, prior.id);
    // A re-run is a job in flight again: same cap as a new one, checked before anything is reset.
    await this.jobs.failSilent(accountId);
    await this.jobs.assertRoom(accountId, 'import');
    await this.prisma.projectJob.updateMany({
      where: { id: prior.id, requestedById: accountId, status: 'failed' },
      data: { status: 'pending', error: null, input: { files }, heartbeatAt: new Date() },
    });
    return this.jobs.dispatch(accountId, { id: prior.id }, 'imports', { retry: true });
  }

  /** Every image: the caller's, uploaded (ready), a PNG / JPEG / WebP, at a planche's ratio. */
  private async assertPlanches(accountId: string, files: { mediaId: string; filename: string }[]): Promise<void> {
    const media = await this.prisma.media.findMany({
      where: { id: { in: files.map((f) => f.mediaId) }, ownerId: accountId },
      select: { id: true, kind: true, status: true, contentType: true, width: true, height: true },
    });
    const byId = new Map(media.map((m) => [m.id, m]));
    for (const f of files) {
      const m = byId.get(f.mediaId);
      if (!m || m.kind !== 'asset' || m.status !== 'ready' || !PLANCHE_TYPES.has(m.contentType) || !PLANCHE_NAME.test(f.filename)) {
        throw new BadRequestException(`${f.filename} : seules les images PNG, JPEG ou WebP envoyées peuvent devenir des planches.`);
      }
      if (!m.width || !m.height || !isPlancheFormat(m.width, m.height)) {
        throw new BadRequestException(`${f.filename} n’a pas le format d’une planche (B5, rapport 3:4 ou 3:2).`);
      }
    }
  }
}

/**
 * The `import` job, in the worker: one card per image, in order, its file registered as the planche's « Encrage »
 * (v1, the importer's) and linked, one transaction per planche. Idempotent: a file whose name the project already
 * holds was made by an earlier attempt and is skipped. The job turns ready in the last transaction.
 */
export async function runImport(
  prisma: PrismaService,
  job: { id: string; projectId: string; chapterId: string | null; requestedById: string; input: unknown },
): Promise<void> {
  const files = ((job.input as { files?: ImportFile[] } | null)?.files ?? []).slice(0, PROJECT_IMPORT_MAX_FILES);
  if (!job.chapterId) throw new ExportRefused('Le chapitre 1 du projet importé n’existe plus.');
  const done = new Set(
    (await prisma.asset.findMany({ where: { projectId: job.projectId, filename: { in: files.map((f) => f.filename) } }, select: { filename: true } })).map((a) => a.filename),
  );
  const todo = files.map((f, position) => ({ ...f, position })).filter((f) => !done.has(f.filename));
  const ready = { status: 'ready', readyAt: new Date(), error: null };
  if (todo.length === 0) {
    await prisma.projectJob.update({ where: { id: job.id }, data: ready });
    return;
  }
  const media = new Map(
    (
      await prisma.media.findMany({
        where: { id: { in: todo.map((f) => f.mediaId) }, ownerId: job.requestedById, kind: 'asset', status: 'ready' },
        select: { id: true, size: true, width: true, height: true },
      })
    ).map((m) => [m.id, m]),
  );
  const missing = todo.find((f) => !media.has(f.mediaId));
  if (missing) throw new ExportRefused(`${missing.filename} n’est plus disponible : importez-le à nouveau.`);
  const type = ASSET_KIND_META.encrage.type;
  for (const [i, f] of todo.entries()) {
    const m = media.get(f.mediaId)!;
    const pageId = uuidv7();
    const assetId = uuidv7();
    await prisma.$transaction(async (tx) => {
      await tx.page.create({
        data: {
          id: pageId, projectId: job.projectId, chapterId: job.chapterId!, title: `Page ${f.position + 1}`, stage: 'scenario', position: f.position,
          fileTags: (m.width ?? 0) > (m.height ?? 0) ? ['double'] : [], linkedFileIds: [assetId], createdById: job.requestedById,
        },
      });
      await tx.asset.create({
        data: { id: assetId, projectId: job.projectId, type: type as never, kind: 'encrage', filename: f.filename, currentVersion: 1, lastVersion: 1, size: m.size, mediaId: m.id },
      });
      await tx.assetVersion.create({ data: { assetId, version: 1, mediaId: m.id, size: m.size, authorId: job.requestedById } });
      await tx.assetPageLink.create({ data: { assetId, pageId } });
      if (i === todo.length - 1) await tx.projectJob.update({ where: { id: job.id }, data: ready });
    });
  }
}
