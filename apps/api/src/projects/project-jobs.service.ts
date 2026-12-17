import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import {
  CHAPTER_EXPORT_FORMATS,
  PROJECT_EXPORT_TTL_DAYS,
  PROJECT_JOBS_IN_FLIGHT_MAX,
  PROJECT_JOB_STALE_MINUTES,
  type CreateProjectExportRequest,
  type ProjectJobItem,
  type ProjectJobPayload,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { MediaService } from '../media/media.service';
import { GROUP_GATE_CREATORS } from './members.service';
import { isMemberOf } from './projects.service';
import { SWEEP_PAGE, afterCursor, sweepPaged } from '../maintenance/sweep';
import { viewingAs } from '../observability/request-context';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A job pending longer than this lost its worker (killed, stalled past retries): it counts as failed. */
const STALE_MS = PROJECT_JOB_STALE_MINUTES * 60_000;
/** Silent since `cutoff`: no heartbeat since then, or never started and requested before then. */
const silentSince = (cutoff: Date) => ({ OR: [{ heartbeatAt: { lt: cutoff } }, { heartbeatAt: null, createdAt: { lt: cutoff } }] });
const isSilent = (row: { createdAt: Date; heartbeatAt?: Date | null }) => (row.heartbeatAt ?? row.createdAt).getTime() < Date.now() - STALE_MS;
const STALE_ERROR = 'Interrompu : relancez-le.';
const NOUNS: Record<string, string> = { duplicate: 'duplications', import: 'imports' };
export const PRINT_NEEDS_VALIDATED = 'L’export prêt-presse demande toutes les planches validées.';

type JobRow = {
  id: string;
  format: string;
  status: string;
  mediaId: string | null;
  error: string | null;
  note?: string | null;
  createdAt: Date;
  resultProject?: { slug: string | null } | null;
};

/**
 * CS-9 / 5F « Exporter » (and CS-12 « Dupliquer », which rides the same rows): the request path only checks
 * and queues; the `project-jobs` worker builds. Members only, like every read of a project's files; a job is
 * visible to the person who asked, while still a member.
 */
@Injectable()
export class ProjectJobsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    private readonly media: MediaService,
  ) {}

  async requestExport(accountId: string, slug: string, body: CreateProjectExportRequest): Promise<ProjectJobItem> {
    const project = await this.memberProject(accountId, slug);
    const perChapter = CHAPTER_EXPORT_FORMATS.includes(body.format);
    let chapterId: string | null = null;
    if (perChapter) {
      const found = body.chapterId && UUID_RE.test(body.chapterId)
        ? await this.prisma.chapter.findFirst({ where: { id: body.chapterId, workId: project.workId }, select: { id: true } })
        : null;
      if (!found) throw new BadRequestException('Choisissez un chapitre du projet.');
      chapterId = found.id;
    }
    if (body.format === 'tome-print') {
      // Checked again by the worker: the planches can move between now and the run.
      const total = await this.prisma.page.count({ where: { projectId: project.id } });
      const open = total ? await this.prisma.page.count({ where: { projectId: project.id, stage: { not: 'valide' } } }) : 0;
      if (total === 0 || open > 0) throw new ConflictException(PRINT_NEEDS_VALIDATED);
    }
    return this.enqueue(accountId, { projectId: project.id, chapterId, format: body.format });
  }

  /** CS-12 « Dupliquer »: any member; the copy is a private solo draft of the structure and the asker's own files
   *  (project-duplicate.ts), so nobody else's work or membership moves. */
  async requestDuplicate(accountId: string, slug: string): Promise<ProjectJobItem> {
    const project = await this.memberProject(accountId, slug);
    return this.enqueue(accountId, { projectId: project.id, chapterId: null, format: 'duplicate' });
  }

  async get(accountId: string, id: string): Promise<ProjectJobItem> {
    let row = UUID_RE.test(id)
      ? await this.prisma.projectJob.findUnique({
          where: { id },
          include: { project: { include: { work: { include: { creators: GROUP_GATE_CREATORS } } } }, resultProject: { select: { slug: true } } },
        })
      : null;
    if (!row || row.requestedById !== accountId || row.project.deletedAt || !isMemberOf(row.project as never, accountId)) {
      throw new NotFoundException('Introuvable');
    }
    if (row.status === 'pending' && isSilent(row)) {
      // A worker killed mid-job never reports: past the window the job is dead, said so once.
      // Task 25: an admin viewing the site as the requester only reads.
      if (!viewingAs()) await this.prisma.projectJob.updateMany({ where: { id: row.id, status: 'pending' }, data: { status: 'failed', error: STALE_ERROR } });
      row = { ...row, status: 'failed', error: STALE_ERROR };
    }
    // Task 25: an export file is the person's private download, never handed out in « Voir en tant que ».
    const url = row.status === 'ready' && row.mediaId && !viewingAs() ? (await this.media.signedUrl(accountId, row.mediaId)).url : null;
    return toItem(row, url);
  }

  /**
   * One job in flight per (person, project, chapter, format), held by a partial unique index (the migration): a
   * concurrent twin gets the job already queued. A per-person cap; then the queue. Jobs silent past STALE_MS
   * (a killed worker) are failed first, so they hold neither the dedup nor the cap.
   */
  async enqueue(accountId: string, data: { projectId: string; chapterId: string | null; format: string }): Promise<ProjectJobItem> {
    const key = { projectId: data.projectId, chapterId: data.chapterId, format: data.format };
    await this.failSilent(accountId);
    const pendingTwin = () => this.prisma.projectJob.findFirst({ where: { requestedById: accountId, status: 'pending', ...key } });
    const same = await pendingTwin();
    if (same) return toItem(same, null);
    await this.assertRoom(accountId, data.format);
    let row: JobRow;
    try {
      row = await this.prisma.projectJob.create({ data: { ...data, requestedById: accountId } });
    } catch (e) {
      const twin = (e as { code?: string }).code === 'P2002' ? await pendingTwin() : null;
      if (twin) return toItem(twin, null);
      throw e;
    }
    return this.dispatch(accountId, row, NOUNS[data.format] ?? 'exports');
  }

  /** The person's jobs silent past STALE_MS are dead: failed, so they hold neither the dedup nor the cap. */
  async failSilent(accountId: string): Promise<void> {
    await this.prisma.projectJob.updateMany({
      where: { requestedById: accountId, status: 'pending', ...silentSince(new Date(Date.now() - STALE_MS)) },
      data: { status: 'failed', error: STALE_ERROR },
    });
  }

  /** 429 past PROJECT_JOBS_IN_FLIGHT_MAX jobs in flight for this person. Checked BEFORE anything is created. */
  async assertRoom(accountId: string, format: string): Promise<void> {
    const inFlight = await this.prisma.projectJob.count({ where: { requestedById: accountId, status: 'pending' } });
    if (inFlight >= PROJECT_JOBS_IN_FLIGHT_MAX) {
      throw new HttpException(`Déjà ${PROJECT_JOBS_IN_FLIGHT_MAX} ${NOUNS[format] ?? 'exports'} en cours : patientez un instant.`, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  /**
   * Hands a committed job row to the queue. A queue outage fails the row (it never stays pending) and answers 503.
   * `retry`: the row ran before under its own BullMQ id (kept in the failed set), so this run gets a fresh one.
   */
  async dispatch(accountId: string, row: { id: string }, noun: string, opts: { retry?: boolean } = {}): Promise<ProjectJobItem> {
    try {
      const jobKey = opts.retry ? `project-job-${row.id}-${Date.now()}` : `project-job-${row.id}`;
      await this.queue.enqueue<ProjectJobPayload>('project-jobs', 'run', { jobId: row.id }, { idempotencyKey: jobKey });
    } catch {
      await this.prisma.projectJob.update({ where: { id: row.id }, data: { status: 'failed', error: 'Service momentanément indisponible.' } });
      throw new ServiceUnavailableException(`Les ${noun} sont momentanément indisponibles. Réessayez dans un instant.`);
    }
    return 'format' in row ? toItem(row as JobRow, null) : this.get(accountId, row.id);
  }

  /** A project the caller is a member of; anything else is the same 404 (no existence leak). */
  private async memberProject(accountId: string, slug: string) {
    const project = await this.prisma.project.findUnique({
      where: { slug, deletedAt: null },
      include: { work: { include: { creators: GROUP_GATE_CREATORS } } },
    });
    if (!project || !isMemberOf(project as never, accountId)) throw new NotFoundException('Projet introuvable');
    return project;
  }
}

function toItem(row: JobRow, url: string | null): ProjectJobItem {
  return {
    id: row.id,
    format: row.format as ProjectJobItem['format'],
    status: row.status as ProjectJobItem['status'],
    url,
    projectSlug: row.resultProject?.slug ?? null,
    error: row.error,
    note: row.note ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Nightly sweep (MaintenanceProcessor): a project job lives PROJECT_EXPORT_TTL_DAYS, then goes with its file.
 * The media first (S3 then row; the job's mediaId is SET NULL by the FK), then the rows.
 */
export async function purgeExpiredProjectJobs(
  prisma: PrismaService,
  media: Pick<MediaService, 'deleteMediaById'>,
  now = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - PROJECT_EXPORT_TTL_DAYS * 24 * 60 * 60 * 1000);
  return sweepPaged<{ id: string; mediaId: string | null }>(
    (cursor) =>
      prisma.projectJob.findMany({
        where: { createdAt: { lt: cutoff }, ...afterCursor(cursor) },
        take: SWEEP_PAGE,
        orderBy: { id: 'asc' },
        select: { id: true, mediaId: true },
      }),
    async (rows) => {
      for (const r of rows) if (r.mediaId) await media.deleteMediaById(r.mediaId);
      const { count } = await prisma.projectJob.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
      return count;
    },
  );
}

/**
 * Nightly sweep: a file a job made that no job holds (the upload went through but the job's own update did not,
 * then a retry made another; tagged at creation, `variants.projectJob`), and the uploads of a failed import.
 */
export async function purgeOrphanJobMedia(prisma: PrismaService, media: Pick<MediaService, 'deleteMediaById'>): Promise<number> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT m.id FROM "Media" m
    WHERE m.kind = 'attachment' AND m.variants ? 'projectJob' AND m."createdAt" < now() - interval '1 hour'
      AND NOT EXISTS (SELECT 1 FROM "ProjectJob" j WHERE j."mediaId" = m.id)
    LIMIT ${SWEEP_PAGE}`;
  // The uploads of a failed import that no file version took (the person can import again: new uploads).
  const uploads = await prisma.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT m.id FROM "ProjectJob" j
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(j.input->'files', '[]'::jsonb)) f
    JOIN "Media" m ON m.id::text = f->>'mediaId'
    WHERE j.format = 'import' AND j.status = 'failed' AND j."createdAt" < now() - interval '1 hour'
      AND NOT EXISTS (SELECT 1 FROM "AssetVersion" v WHERE v."mediaId" = m.id)
    LIMIT ${SWEEP_PAGE}`;
  const all = [...rows, ...uploads];
  for (const r of all) await media.deleteMediaById(r.id);
  return all.length;
}
