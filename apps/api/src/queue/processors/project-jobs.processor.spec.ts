import { ProjectJobsProcessor } from './project-jobs.processor';
import * as builder from '../../projects/project-export';

jest.mock('../../projects/project-export', () => {
  const actual = jest.requireActual('../../projects/project-export');
  return { ...actual, buildProjectExport: jest.fn() };
});
const build = builder.buildProjectExport as jest.Mock;

const ROW = (o: Record<string, unknown> = {}) => ({ id: 'job-1', projectId: 'proj-1', chapterId: 'c2', requestedById: 'acc-me', format: 'chapter-pdf', status: 'pending', ...o });

function setup(row: Record<string, unknown> | null = ROW()) {
  const prisma = { projectJob: { findUnique: jest.fn().mockResolvedValue(row), update: jest.fn().mockResolvedValue({}) } };
  const media = { createPrivateFile: jest.fn().mockResolvedValue({ mediaId: 'm-1' }) };
  const s3 = { getObjectBuffer: jest.fn(), getObjectStream: jest.fn() };
  return { prisma, media, proc: new ProjectJobsProcessor(prisma as never, media as never, s3 as never) };
}
const bull = (attemptsMade: number, attempts = 3) => ({ attemptsMade, opts: { attempts } }) as never;

beforeEach(() => build.mockReset());

describe('ProjectJobsProcessor (CS-9 5F exports)', () => {
  it('builds the file, stores it privately for the person who asked, marks the job ready', async () => {
    const file = { body: Buffer.from('%PDF'), contentType: 'application/pdf', ext: 'pdf', downloadName: 'x.pdf' };
    build.mockResolvedValue(file);
    const { proc, prisma, media } = setup();
    await proc.process({ jobId: 'job-1' }, bull(0));
    expect(build).toHaveBeenCalledWith(expect.anything(), { format: 'chapter-pdf', projectId: 'proj-1', chapterId: 'c2' });
    expect(media.createPrivateFile).toHaveBeenCalledWith('acc-me', file.body, file);
    expect(prisma.projectJob.update).toHaveBeenCalledWith({ where: { id: 'job-1' }, data: { status: 'ready', mediaId: 'm-1', readyAt: expect.any(Date), error: null } });
  });

  it('is idempotent: a ready or missing job is left alone', async () => {
    for (const row of [ROW({ status: 'ready' }), null]) {
      const { proc, media } = setup(row);
      await proc.process({ jobId: 'job-1' }, bull(0));
      expect(media.createPrivateFile).not.toHaveBeenCalled();
    }
    expect(build).not.toHaveBeenCalled();
  });

  it('a refusal fails the job with its reason and is not retried', async () => {
    build.mockRejectedValue(new builder.ExportRefused('Ce chapitre n’a pas encore de scénario.'));
    const { proc, prisma } = setup();
    await expect(proc.process({ jobId: 'job-1' }, bull(0))).resolves.toBeUndefined();
    expect(prisma.projectJob.update).toHaveBeenCalledWith({ where: { id: 'job-1' }, data: { status: 'failed', error: 'Ce chapitre n’a pas encore de scénario.' } });
  });

  it('an unexpected error retries, and fails the job only on the last attempt', async () => {
    build.mockRejectedValue(new Error('S3 timeout'));
    const first = setup();
    await expect(first.proc.process({ jobId: 'job-1' }, bull(0))).rejects.toThrow('S3 timeout');
    expect(first.prisma.projectJob.update).not.toHaveBeenCalled();
    const last = setup();
    await expect(last.proc.process({ jobId: 'job-1' }, bull(2))).rejects.toThrow('S3 timeout');
    expect(last.prisma.projectJob.update).toHaveBeenCalledWith({ where: { id: 'job-1' }, data: { status: 'failed', error: expect.stringMatching(/a échoué/) } });
  });
});
