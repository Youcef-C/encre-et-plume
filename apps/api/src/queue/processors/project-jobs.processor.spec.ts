import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ProjectJobsProcessor } from './project-jobs.processor';
import * as builder from '../../projects/project-export';

jest.mock('../../projects/project-duplicate', () => ({ duplicateProject: jest.fn() }));
import { duplicateProject } from '../../projects/project-duplicate';
jest.mock('../../projects/project-export', () => {
  const actual = jest.requireActual('../../projects/project-export');
  return { ...actual, buildProjectExport: jest.fn() };
});
const build = builder.buildProjectExport as jest.Mock;

const MEMBER_PROJECT = { ownerId: 'acc-owner', deletedAt: null, work: { creators: [{ accountId: 'acc-me', groupRole: 'member', permissions: [] }] } };
const ROW = (o: Record<string, unknown> = {}) => ({ id: 'job-1', projectId: 'proj-1', chapterId: 'c2', requestedById: 'acc-me', format: 'chapter-pdf', status: 'pending', project: MEMBER_PROJECT, ...o });

function setup(row: Record<string, unknown> | null = ROW()) {
  const prisma = {
    projectJob: { findUnique: jest.fn().mockResolvedValue(row), update: jest.fn().mockResolvedValue({}), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    account: { findUnique: jest.fn().mockResolvedValue({ displayName: 'Maya Chen' }) },
  };
  const media = { createPrivateFile: jest.fn().mockResolvedValue({ mediaId: 'm-1' }) };
  const s3 = { getObjectBuffer: jest.fn(), getObjectStream: jest.fn() };
  const notifications = { create: jest.fn().mockResolvedValue(null) };
  return { prisma, media, notifications, proc: new ProjectJobsProcessor(prisma as never, media as never, s3 as never, notifications as never) };
}
const bull = (attemptsMade: number, attempts = 3) => ({ attemptsMade, opts: { attempts } }) as never;

beforeEach(() => build.mockReset());

describe('ProjectJobsProcessor (CS-9 5F exports)', () => {
  it('builds the file, stores it privately for the person who asked, marks the job ready', async () => {
    const file = { body: Buffer.from('%PDF'), contentType: 'application/pdf', ext: 'pdf', downloadName: 'x.pdf' };
    build.mockResolvedValue(file);
    const { proc, prisma, media } = setup();
    await proc.process({ jobId: 'job-1' }, bull(0));
    expect(build).toHaveBeenCalledWith(expect.anything(), { format: 'chapter-pdf', projectId: 'proj-1', chapterId: 'c2' }, expect.any(String));
    expect(media.createPrivateFile).toHaveBeenCalledWith('acc-me', file.body, file, 'job-1'); // tagged with its job (orphan sweep)
    expect(prisma.projectJob.update).toHaveBeenCalledWith({ where: { id: 'job-1' }, data: { status: 'ready', mediaId: 'm-1', readyAt: expect.any(Date), error: null } });
  });

  it('« Dupliquer »: copies the project, points the job at the copy and tells the other members', async () => {
    (duplicateProject as jest.Mock).mockResolvedValue({ projectId: 'proj-2', slug: 'lame-de-fond-copie', title: 'Lame de fond (copie)', notify: ['acc-theo'] });
    const { proc, prisma, notifications } = setup(ROW({ format: 'duplicate', chapterId: null }));
    await proc.process({ jobId: 'job-1' }, bull(0));
    expect(duplicateProject).toHaveBeenCalledWith(expect.anything(), 'proj-1', 'acc-me', 'job-1'); // marks the job ready in its transaction
    expect(prisma.projectJob.update).not.toHaveBeenCalled();
    expect(notifications.create).toHaveBeenCalledWith({
      recipientId: 'acc-theo',
      type: 'project_activity',
      refId: 'proj-2',
      sourceUserId: 'acc-me',
      message: 'Maya Chen a dupliqué le projet : vous êtes membre de « Lame de fond (copie) ».',
    });
    expect(build).not.toHaveBeenCalled();
  });

  it('builds in a temp folder of its own and removes it, success or failure', async () => {
    let dir = '';
    build.mockImplementation(async (_d: unknown, _j: unknown, d: string) => {
      dir = d;
      await writeFile(join(d, 'planches.pdf'), '%PDF');
      return { body: { path: join(d, 'planches.pdf') }, contentType: 'application/pdf', ext: 'pdf', downloadName: 'x.pdf' };
    });
    const ok = setup();
    await ok.proc.process({ jobId: 'job-1' }, bull(0));
    expect(dir).toContain('ep-job-');
    expect(existsSync(dir)).toBe(false);
    build.mockImplementation(async (_d: unknown, _j: unknown, d: string) => {
      dir = d;
      throw new builder.ExportRefused('non');
    });
    await setup().proc.process({ jobId: 'job-1' }, bull(0));
    expect(existsSync(dir)).toBe(false);
  });

  it('re-checks membership when the job runs: someone who left (or a deleted project) gets nothing built', async () => {
    for (const project of [{ ...MEMBER_PROJECT, work: { creators: [] } }, { ...MEMBER_PROJECT, deletedAt: new Date() }]) {
      const { proc, prisma, media } = setup(ROW({ project }));
      await proc.process({ jobId: 'job-1' }, bull(0));
      expect(prisma.projectJob.update).toHaveBeenCalledWith({ where: { id: 'job-1' }, data: { status: 'failed', error: 'Vous n’êtes plus membre de ce projet.' } });
      expect(media.createPrivateFile).not.toHaveBeenCalled();
    }
    expect(build).not.toHaveBeenCalled();
    expect(duplicateProject).not.toHaveBeenCalled();
  });

  it('a job that dies (stalled, killed) is failed from the dead-letter hook, if still pending', async () => {
    const { proc, prisma } = setup();
    await proc.onDeadLetter({ jobId: 'job-1' });
    expect(prisma.projectJob.updateMany).toHaveBeenCalledWith({ where: { id: 'job-1', status: 'pending' }, data: { status: 'failed', error: expect.stringMatching(/échoué/) } });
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
