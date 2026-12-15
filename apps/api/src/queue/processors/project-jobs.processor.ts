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
import { NotificationsService } from '../../notifications/notifications.service';
import { GROUP_GATE_CREATORS } from '../../projects/members.service';
import { isMemberOf } from '../../projects/projects.service';

/**
 * CS-9 / 5F « Exporter »: builds one export file off the request path and stores it as the asker's private
 * media (signed download through GET /project-jobs/:id). CS-12 « Dupliquer » runs here too (a copy of the
 * project, see project-duplicate.ts). A refusal (`ExportRefused`) fails the job with its
 * French reason at once; anything else retries and fails the job on the last attempt only.
 */
@Injectable()
export class ProjectJobsProcessor implements JobProcessor<ProjectJobPayload> {
  readonly queue = 'project-jobs' as const;
  readonly concurrency = 1; // CPU (sharp) and memory bound
  private readonly logger = new Logger(ProjectJobsProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly s3: S3StorageService,
    private readonly notifications: NotificationsService,
  ) {}

  async process({ jobId }: ProjectJobPayload, job?: Job): Promise<void> {
    const row = await this.prisma.projectJob.findUnique({
      where: { id: jobId },
      include: { project: { include: { work: { include: { creators: GROUP_GATE_CREATORS } } } } },
    });
    if (!row || row.status === 'ready') return;
    const fail = (error: string) => this.prisma.projectJob.update({ where: { id: jobId }, data: { status: 'failed', error } });
    // Membership is checked again when the job runs: someone who left since asking gets nothing built.
    if (row.project.deletedAt || !isMemberOf(row.project as never, row.requestedById)) {
      await fail('Vous n’êtes plus membre de ce projet.');
      return;
    }
    // Files are built in a temp folder of the job's own, removed whatever happens.
    const dir = await mkdtemp(join(tmpdir(), 'ep-job-'));
    try {
      if (row.format === 'duplicate') return await this.duplicate(row.id, row.projectId, row.requestedById);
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
      if (last) await fail(row.format === 'duplicate' ? 'La copie a échoué. Réessayez dans un instant.' : 'L’export a échoué. Réessayez dans un instant.');
      throw err;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Dead-lettered (or stalled past BullMQ's limit) without `process` reporting: fail the row it left pending. */
  async onDeadLetter({ jobId }: ProjectJobPayload): Promise<void> {
    await this.prisma.projectJob.updateMany({ where: { id: jobId, status: 'pending' }, data: { status: 'failed', error: 'Le traitement a échoué. Réessayez dans un instant.' } });
  }

  /** CS-12 « Dupliquer »: the copy, then the job points at it; the other current members are told (never silent). */
  private async duplicate(jobId: string, projectId: string, actorId: string): Promise<void> {
    const copy = await duplicateProject({ prisma: this.prisma, s3: this.s3 }, projectId, actorId, jobId);
    const actor = await this.prisma.account.findUnique({ where: { id: actorId }, select: { displayName: true } });
    const message = `${actor?.displayName ?? 'Une personne responsable'} a dupliqué le projet : vous êtes membre de « ${copy.title} ».`;
    for (const recipientId of copy.notify) {
      await this.notifications.create({ recipientId, type: 'project_activity', refId: copy.projectId, sourceUserId: actorId, message }).catch(() => null);
    }
  }
}
