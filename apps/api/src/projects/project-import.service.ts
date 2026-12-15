import { BadRequestException, Injectable } from '@nestjs/common';
import { ASSET_KIND_META, PROJECT_IMPORT_MAX_FILES, isPlancheFormat, type ImportProjectRequest, type ProjectJobItem } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { uuidv7 } from '../prisma/uuid.util';
import { ProjectsService } from './projects.service';
import { ChaptersService } from './chapters.service';
import { ProjectJobsService } from './project-jobs.service';
import { ExportRefused } from './project-export';

const PLANCHE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const PLANCHE_NAME = /\.(png|jpe?g|webp)$/i; // `plancheArt` reads the art by extension

type ImportFile = { mediaId: string; filename: string };

/**
 * CS-12 « Importer » (Studio 3A): a new manga project from planche images the person already drew. The images are
 * uploaded first (F-10 presigned, kind `asset`). The request checks them all, makes the CS-1 project and its
 * chapter 1, and queues an `import` job; the worker (`runImport`) makes the cards and files. A retried request
 * with the same idempotency key returns that job, never a second project.
 */
@Injectable()
export class ProjectImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly projects: ProjectsService,
    private readonly chapters: ChaptersService,
    private readonly jobs: ProjectJobsService,
  ) {}

  async importProject(accountId: string, body: ImportProjectRequest): Promise<ProjectJobItem> {
    const title = (body.title ?? '').trim();
    if (!title) throw new BadRequestException('Un titre est requis');
    const files = body.files ?? [];
    if (files.length === 0 || files.length > PROJECT_IMPORT_MAX_FILES) {
      throw new BadRequestException(`Choisissez entre 1 et ${PROJECT_IMPORT_MAX_FILES} planches.`);
    }
    const prior = await this.prisma.projectJob.findUnique({
      where: { requestedById_idempotencyKey: { requestedById: accountId, idempotencyKey: body.idempotencyKey } },
      select: { id: true },
    });
    if (prior) return this.jobs.get(accountId, prior.id);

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

    const project = await this.projects.create(accountId, { type: 'manga', title });
    const chapter = await this.chapters.create(accountId, project.slug, { number: 1, targetPages: files.length });
    return this.jobs.enqueue(accountId, {
      projectId: project.id,
      resultProjectId: project.id,
      chapterId: chapter.id,
      format: 'import',
      input: { files: files.map(({ mediaId, filename }) => ({ mediaId, filename })) },
      idempotencyKey: body.idempotencyKey,
    });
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
