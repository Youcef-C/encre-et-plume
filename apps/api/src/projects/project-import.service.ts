import { BadRequestException, Injectable } from '@nestjs/common';
import { PROJECT_IMPORT_MAX_FILES, isPlancheFormat, type ImportProjectRequest, type ImportProjectResponse } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectsService } from './projects.service';
import { ChaptersService } from './chapters.service';
import { PagesService } from './pages.service';
import { AssetsService } from './assets.service';

const PLANCHE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const PLANCHE_NAME = /\.(png|jpe?g|webp)$/i; // `plancheArt` reads the art by extension

/**
 * CS-12 « Importer » (Studio 3A): a new manga project from planche images the person already drew. The
 * images are uploaded first (F-10 presigned, kind `asset`); this checks them all, then goes through the
 * ordinary paths: the CS-1 project, chapter 1, one card per image with its file as the planche's « Encrage »
 * (same format rule as an import in Fichiers). DB rows only, no bytes: it stays on the request path.
 * ponytail: ~15 small queries per planche, so PROJECT_IMPORT_MAX_FILES (100) bounds it to a few seconds;
 * if imports grow past one chapter, queue the cards + files as a `project-jobs` job after creating the project.
 */
@Injectable()
export class ProjectImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly projects: ProjectsService,
    private readonly chapters: ChaptersService,
    private readonly pages: PagesService,
    private readonly assets: AssetsService,
  ) {}

  async importProject(accountId: string, body: ImportProjectRequest): Promise<ImportProjectResponse> {
    const title = (body.title ?? '').trim();
    if (!title) throw new BadRequestException('Un titre est requis');
    const files = body.files ?? [];
    if (files.length === 0 || files.length > PROJECT_IMPORT_MAX_FILES) {
      throw new BadRequestException(`Choisissez entre 1 et ${PROJECT_IMPORT_MAX_FILES} planches.`);
    }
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

    const { slug } = await this.projects.create(accountId, { type: 'manga', title });
    const chapter = await this.chapters.create(accountId, slug, { number: 1, targetPages: files.length });
    for (const f of files) {
      const page = await this.pages.createPage(accountId, slug, { chapterId: chapter.id });
      await this.assets.createAsset(accountId, slug, { mediaId: f.mediaId, filename: f.filename, kind: 'encrage', pageId: page.id });
    }
    return { slug };
  }
}
