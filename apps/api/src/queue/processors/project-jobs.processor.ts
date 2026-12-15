import { Injectable, Logger } from '@nestjs/common';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Job } from 'bullmq';
import type { ProjectExportFormat, ProjectJobPayload } from '@encre-et-plume/shared';
import type { JobProcessor } from '../job-processor';
import { PrismaService } from '../../prisma/prisma.service';
import { MediaService } from '../../media/media.service';
import { S3StorageService } from '../../media/s3-storage.service';
import { ExportRefused, buildProjectExport } from '../../projects/project-export';
import { duplicateProject } from '../../projects/project-duplicate';
import { runImport } from '../../projects/project-import.service';
import { GROUP_GATE_CREATORS } from '../../projects/members.service';
import { isMemberOf } from '../../projects/projects.service';

/**
 * CS-9 / 5F « Exporter »: builds one export file off the request path and stores it as the asker's private
 * media (signed download through GET /project-jobs/:id). CS-12 « Dupliquer » runs here too (a copy of the
 * project, see project-duplicate.ts). A refusal (`ExportRefused`) fails the job with its
 * French reason at once; anything else retries and fails the job on the last attempt only.
 */
/** Well inside the 30-minute staleness window. */
const HEARTBEAT_MS = 5 * 60_000;

const FAILED: Record<string, string> = {
  duplicate: 'La copie a échoué. Réessayez dans un instant.',
  import: 'L’import a échoué. Réessayez dans un instant.',
};

@Injectable()
export class ProjectJobsProcessor implements JobProcessor<ProjectJobPayload> {
  readonly queue = 'project-jobs' as const;
  readonly concurrency = 1; // CPU (sharp) and memory bound
  private readonly logger = new Logger(ProjectJobsProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly s3: S3StorageService,
  ) {}

  async process({ jobId }: ProjectJobPayload, job?: Job): Promise<void> {
    const row = await this.prisma.projectJob.findUnique({
      where: { id: jobId },
      include: { project: { include: { work: { include: { creators: GROUP_GATE_CREATORS } } } } },
    });
    // Ready: done. Failed: refused, or given up by the 30-minute rule (nobody waits for it any more).
    if (!row || row.status !== 'pending') return;
    const fail = (error: string) => this.prisma.projectJob.update({ where: { id: jobId }, data: { status: 'failed', error } });
    // Membership is checked again when the job runs: someone who left since asking gets nothing built.
    if (row.project.deletedAt || !isMemberOf(row.project as never, row.requestedById)) {
      await fail('Vous n’êtes plus membre de ce projet.');
      return;
    }
    // The heartbeat: staleness counts from the last one, so a long export is never taken for a dead job.
    const beat = () => this.prisma.projectJob.updateMany({ where: { id: jobId, status: 'pending' }, data: { heartbeatAt: new Date() } });
    if ((await beat()).count === 0) return; // failed in the meantime
    const heart = setInterval(() => void beat().catch(() => undefined), HEARTBEAT_MS);
    heart.unref?.();
    // Files are built in a temp folder of the job's own, removed whatever happens.
    const dir = await mkdtemp(join(tmpdir(), 'ep-job-'));
    try {
      if (row.format === 'duplicate') return await this.duplicate(row.id, row.projectId, row.requestedById);
      if (row.format === 'import') return await runImport(this.prisma, row);
      const file = await buildProjectExport(
        { prisma: this.prisma, s3: this.s3 },
        { format: row.format as ProjectExportFormat, projectId: row.projectId, chapterId: row.chapterId },
        dir,
      );
      const { mediaId } = await this.media.createPrivateFile(row.requestedById, file.body, file, row.id);
      await this.prisma.projectJob.update({ where: { id: jobId }, data: { status: 'ready', mediaId, readyAt: new Date(), error: null } });
    } catch (err) {
      if (err instanceof ExportRefused) {
        await fail(err.message);
        return;
      }
      const last = !job || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      this.logger.warn(`project job ${jobId} (${row.format}) failed${last ? '' : ', retrying'}: ${(err as Error).message}`);
      if (last) await fail(FAILED[row.format] ?? 'L’export a échoué. Réessayez dans un instant.');
      throw err;
    } finally {
      clearInterval(heart);
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Dead-lettered (or stalled past BullMQ's limit) without `process` reporting: fail the row it left pending. */
  async onDeadLetter({ jobId }: ProjectJobPayload): Promise<void> {
    await this.prisma.projectJob.updateMany({ where: { id: jobId, status: 'pending' }, data: { status: 'failed', error: 'Le traitement a échoué. Réessayez dans un instant.' } });
  }

  /** CS-12 « Dupliquer »: a private solo draft; the job turns ready in the copy's own transaction. Nobody else is
   *  told: nothing of theirs moved. */
  private async duplicate(jobId: string, projectId: string, actorId: string): Promise<void> {
    await duplicateProject({ prisma: this.prisma, s3: this.s3 }, projectId, actorId, jobId);
  }
}
