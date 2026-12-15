import { Injectable, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import type { ProjectExportFormat, ProjectJobPayload } from '@encre-et-plume/shared';
import type { JobProcessor } from '../job-processor';
import { PrismaService } from '../../prisma/prisma.service';
import { MediaService } from '../../media/media.service';
import { S3StorageService } from '../../media/s3-storage.service';
import { ExportRefused, buildProjectExport } from '../../projects/project-export';

/**
 * CS-9 / 5F « Exporter »: builds one export file off the request path and stores it as the asker's private
 * media (signed download through GET /project-jobs/:id). A refusal (`ExportRefused`) fails the job with its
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
  ) {}

  async process({ jobId }: ProjectJobPayload, job?: Job): Promise<void> {
    const row = await this.prisma.projectJob.findUnique({ where: { id: jobId } });
    if (!row || row.status === 'ready') return;
    const fail = (error: string) => this.prisma.projectJob.update({ where: { id: jobId }, data: { status: 'failed', error } });
    try {
      const file = await buildProjectExport(
        { prisma: this.prisma, s3: this.s3 },
        { format: row.format as ProjectExportFormat, projectId: row.projectId, chapterId: row.chapterId },
      );
      const { mediaId } = await this.media.createPrivateFile(row.requestedById, file.body, file);
      await this.prisma.projectJob.update({ where: { id: jobId }, data: { status: 'ready', mediaId, readyAt: new Date(), error: null } });
    } catch (err) {
      if (err instanceof ExportRefused) {
        await fail(err.message);
        return;
      }
      const last = !job || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      this.logger.warn(`project job ${jobId} (${row.format}) failed${last ? '' : ', retrying'}: ${(err as Error).message}`);
      if (last) await fail('L’export a échoué. Réessayez dans un instant.');
      throw err;
    }
  }
}
