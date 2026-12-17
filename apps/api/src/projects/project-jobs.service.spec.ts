import { BadRequestException, ConflictException, HttpException, NotFoundException } from '@nestjs/common';
import { ProjectJobsService, purgeExpiredProjectJobs, purgeOrphanJobMedia } from './project-jobs.service';
import { requestContext } from '../observability/request-context';

const CH = '0190a000-0000-7000-8000-0000000000c2';
const JOB = '0190a000-0000-7000-8000-0000000000a1';

const PROJECT = (o: Record<string, unknown> = {}) => ({
  id: 'proj-1',
  slug: 'lame-de-fond',
  ownerId: 'acc-owner',
  visibility: 'prive',
  workId: 'work-1',
  deletedAt: null,
  work: { creators: [{ accountId: 'acc-me', groupRole: 'member', permissions: ['ecriture'] }] },
  ...o,
});
const ROW = (o: Record<string, unknown> = {}) => ({
  id: JOB,
  projectId: 'proj-1',
  chapterId: CH,
  requestedById: 'acc-me',
  format: 'chapter-pdf',
  status: 'pending',
  mediaId: null,
  resultProjectId: null,
  error: null,
  createdAt: new Date('2026-12-15T10:00:00Z'),
  ...o,
});

function setup() {
  const prisma = {
    project: { findUnique: jest.fn().mockResolvedValue(PROJECT()) },
    chapter: { findFirst: jest.fn().mockResolvedValue({ id: CH }) },
    page: { count: jest.fn().mockResolvedValue(0) },
    projectJob: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve(ROW(data))),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };
  const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
  const media = { signedUrl: jest.fn().mockResolvedValue({ url: 'https://s3/signed', expiresIn: 300 }) };
  const service = new ProjectJobsService(prisma as never, queue as never, media as never);
  return { prisma, queue, media, service };
}

describe('ProjectJobsService.requestExport (CS-9 5F)', () => {
  it('a member queues a chapter export: a pending row, the job off the request path', async () => {
    const { service, prisma, queue } = setup();
    const job = await service.requestExport('acc-me', 'lame-de-fond', { format: 'chapter-pdf', chapterId: CH });
    expect(prisma.chapter.findFirst).toHaveBeenCalledWith({ where: { id: CH, workId: 'work-1' }, select: { id: true } });
    expect(prisma.projectJob.create).toHaveBeenCalledWith({ data: { projectId: 'proj-1', chapterId: CH, requestedById: 'acc-me', format: 'chapter-pdf' } });
    expect(queue.enqueue).toHaveBeenCalledWith('project-jobs', 'run', { jobId: JOB }, { idempotencyKey: `project-job-${JOB}` });
    expect(job).toEqual({ id: JOB, format: 'chapter-pdf', status: 'pending', url: null, projectSlug: null, error: null, note: null, createdAt: '2026-12-15T10:00:00.000Z' });
  });

  it('404 for a non-member, nothing queued', async () => {
    const { service, prisma, queue } = setup();
    prisma.project.findUnique.mockResolvedValue(PROJECT({ work: { creators: [] } }));
    await expect(service.requestExport('acc-stranger', 'lame-de-fond', { format: 'tome-dossier' })).rejects.toBeInstanceOf(NotFoundException);
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('a chapter export needs one of this project’s chapters', async () => {
    const { service, prisma } = setup();
    await expect(service.requestExport('acc-me', 'lame-de-fond', { format: 'chapter-png' })).rejects.toBeInstanceOf(BadRequestException);
    prisma.chapter.findFirst.mockResolvedValue(null);
    await expect(service.requestExport('acc-me', 'lame-de-fond', { format: 'chapter-png', chapterId: CH })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('a tome export ignores a chapter', async () => {
    const { service, prisma } = setup();
    await service.requestExport('acc-me', 'lame-de-fond', { format: 'project-archive', chapterId: CH });
    expect(prisma.projectJob.create).toHaveBeenCalledWith({ data: expect.objectContaining({ chapterId: null, format: 'project-archive' }) });
  });

  it('« PDF prêt-presse » is refused up front while a planche is not validated (409)', async () => {
    const { service, prisma } = setup();
    prisma.page.count.mockResolvedValueOnce(4).mockResolvedValueOnce(1); // 4 planches, 1 not validated
    await expect(service.requestExport('acc-me', 'lame-de-fond', { format: 'tome-print' })).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.page.count).toHaveBeenLastCalledWith({ where: { projectId: 'proj-1', stage: { not: 'valide' } } });
  });

  it('the same export already in flight is returned, not queued twice', async () => {
    const { service, prisma, queue } = setup();
    prisma.projectJob.findFirst.mockResolvedValue(ROW());
    const job = await service.requestExport('acc-me', 'lame-de-fond', { format: 'chapter-pdf', chapterId: CH });
    expect(job.id).toBe(JOB);
    expect(prisma.projectJob.create).not.toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('a job silent for over 30 minutes (no start, no heartbeat) is dead: failed before the dedup and the cap look', async () => {
    const { service, prisma } = setup();
    await service.requestExport('acc-me', 'lame-de-fond', { format: 'tome-dossier' });
    const stale = prisma.projectJob.updateMany.mock.calls[0][0];
    expect(stale.where).toMatchObject({ requestedById: 'acc-me', status: 'pending' });
    // Silence counts from the last heartbeat (the worker beats while it runs), else from the request.
    const [beat, queued] = stale.where.OR;
    expect(Date.now() - beat.heartbeatAt.lt.getTime()).toBeGreaterThanOrEqual(30 * 60_000 - 1000);
    expect(queued).toMatchObject({ heartbeatAt: null });
    expect(Date.now() - queued.createdAt.lt.getTime()).toBeGreaterThanOrEqual(30 * 60_000 - 1000);
    expect(stale.data).toMatchObject({ status: 'failed' });
    expect(prisma.projectJob.updateMany.mock.invocationCallOrder[0]).toBeLessThan(prisma.projectJob.findFirst.mock.invocationCallOrder[0]!);
  });

  it('the dedup is atomic: a concurrent twin (unique violation) returns the job already in flight', async () => {
    const { service, prisma, queue } = setup();
    prisma.projectJob.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(ROW({ id: 'twin' }));
    prisma.projectJob.create.mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));
    const job = await service.requestExport('acc-me', 'lame-de-fond', { format: 'chapter-pdf', chapterId: CH });
    expect(job.id).toBe('twin');
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('429 past the per-person cap of jobs in flight', async () => {
    const { service, prisma } = setup();
    prisma.projectJob.count.mockResolvedValue(3);
    const err = await service.requestExport('acc-me', 'lame-de-fond', { format: 'tome-dossier' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(429);
  });

  it('a queue outage fails the row and answers 503', async () => {
    const { service, prisma, queue } = setup();
    queue.enqueue.mockRejectedValue(new Error('redis down'));
    const err = await service.requestExport('acc-me', 'lame-de-fond', { format: 'tome-dossier' }).catch((e: unknown) => e);
    expect((err as HttpException).getStatus()).toBe(503);
    expect(prisma.projectJob.update).toHaveBeenCalledWith({ where: { id: JOB }, data: { status: 'failed', error: expect.any(String) } });
  });
});

describe('ProjectJobsService.requestDuplicate (CS-12 « Dupliquer »: a solo draft)', () => {
  it('any member queues a copy of the project (not only the leadership)', async () => {
    const { service, prisma, queue } = setup(); // acc-me is a plain member
    const job = await service.requestDuplicate('acc-me', 'lame-de-fond');
    expect(prisma.projectJob.create).toHaveBeenCalledWith({ data: { projectId: 'proj-1', chapterId: null, format: 'duplicate', requestedById: 'acc-me' } });
    expect(queue.enqueue).toHaveBeenCalled();
    expect(job.format).toBe('duplicate');
  });

  it('404 for a non-member, nothing queued', async () => {
    const { service, prisma, queue } = setup();
    prisma.project.findUnique.mockResolvedValue(PROJECT({ work: { creators: [] } }));
    await expect(service.requestDuplicate('acc-stranger', 'lame-de-fond')).rejects.toBeInstanceOf(NotFoundException);
    expect(queue.enqueue).not.toHaveBeenCalled();
  });
});

describe('ProjectJobsService.dispatch', () => {
  it('a re-run gets a fresh queue id (the failed run keeps its own in BullMQ, re-adding it would be a no-op)', async () => {
    const { service, queue, prisma } = setup();
    prisma.projectJob.findUnique.mockResolvedValue({ ...ROW({ format: 'import' }), project: PROJECT({ ownerId: 'acc-me' }), resultProject: null });
    await service.dispatch('acc-me', { id: JOB }, 'imports', { retry: true });
    const id = queue.enqueue.mock.calls[0][3].idempotencyKey as string;
    expect(id).toMatch(new RegExp(`^project-job-${JOB}-\\d+$`));
  });

  it('a queue outage fails the committed row and answers 503 in the job\'s words', async () => {
    const { service, queue, prisma } = setup();
    queue.enqueue.mockRejectedValue(new Error('redis down'));
    const err = await service.dispatch('acc-me', { id: JOB }, 'imports').catch((e: unknown) => e);
    expect((err as HttpException).getStatus()).toBe(503);
    expect((err as Error).message).toContain('Les imports sont momentanément indisponibles');
    expect(prisma.projectJob.update).toHaveBeenCalledWith({ where: { id: JOB }, data: { status: 'failed', error: expect.any(String) } });
  });
});

describe('wording follows the job', () => {
  it('a duplicate past the cap speaks of duplications, not exports', async () => {
    const { service, prisma } = setup();
    prisma.projectJob.count.mockResolvedValue(3);
    await expect(service.requestDuplicate('acc-me', 'lame-de-fond')).rejects.toThrow('Déjà 3 duplications en cours');
  });
});

describe('ProjectJobsService.get', () => {
  const withProject = (o: Record<string, unknown> = {}) => ({ ...ROW(o), project: PROJECT(), resultProject: null });

  it('a ready export comes back with a signed download for the person who asked', async () => {
    const { service, prisma, media } = setup();
    prisma.projectJob.findUnique.mockResolvedValue(withProject({ status: 'ready', mediaId: 'm-1' }));
    const job = await service.get('acc-me', JOB);
    expect(media.signedUrl).toHaveBeenCalledWith('acc-me', 'm-1');
    expect(job).toMatchObject({ status: 'ready', url: 'https://s3/signed' });
  });

  it('404 for anybody else, and for a member who left the project since', async () => {
    const { service, prisma } = setup();
    prisma.projectJob.findUnique.mockResolvedValue(withProject());
    await expect(service.get('acc-other', JOB)).rejects.toBeInstanceOf(NotFoundException);
    prisma.projectJob.findUnique.mockResolvedValue({ ...withProject(), project: PROJECT({ work: { creators: [] } }) });
    await expect(service.get('acc-me', JOB)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.get('acc-me', 'not-a-uuid')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a ready duplicate names the new project, with its caveat when the shared scenario stayed behind', async () => {
    const { service, prisma } = setup();
    prisma.projectJob.findUnique.mockResolvedValue({
      ...withProject({ format: 'duplicate', status: 'ready', chapterId: null, note: 'Le scénario partagé n’est pas copié.' }),
      resultProject: { slug: 'lame-de-fond-copie' },
    });
    expect(await service.get('acc-me', JOB)).toMatchObject({ format: 'duplicate', status: 'ready', projectSlug: 'lame-de-fond-copie', url: null, note: 'Le scénario partagé n’est pas copié.' });
  });

  it('a long export still beating is NOT stale, however old the request', async () => {
    const { service, prisma } = setup();
    prisma.projectJob.findUnique.mockResolvedValue(withProject({ createdAt: new Date(Date.now() - 3 * 3600_000), heartbeatAt: new Date(Date.now() - 4 * 60_000) }));
    expect(await service.get('acc-me', JOB)).toMatchObject({ status: 'pending' });
    expect(prisma.projectJob.updateMany).not.toHaveBeenCalled();
  });

  it('a job pending for over 30 minutes reads failed (and is marked so)', async () => {
    const { service, prisma } = setup();
    prisma.projectJob.findUnique.mockResolvedValue(withProject({ createdAt: new Date(Date.now() - 31 * 60_000) }));
    expect(await service.get('acc-me', JOB)).toMatchObject({ status: 'failed', error: expect.stringMatching(/interrompu/i) });
    expect(prisma.projectJob.updateMany).toHaveBeenCalledWith({ where: { id: JOB, status: 'pending' }, data: { status: 'failed', error: expect.any(String) } });
  });

  it('Task 25 fix 2: an admin viewing the site as the requester sees a ready export without its download link', async () => {
    const { service, prisma, media } = setup();
    prisma.projectJob.findUnique.mockResolvedValue(withProject({ status: 'ready', mediaId: 'm-1' }));
    const job = await requestContext.run({ requestId: 'r', viewAs: { adminId: 'admin-1', targetId: 'acc-me' } }, () => service.get('acc-me', JOB));
    expect(job).toMatchObject({ status: 'ready', url: null });
    expect(media.signedUrl).not.toHaveBeenCalled();
  });

  it('Task 25: an admin viewing the site as the requester reads it failed without marking it', async () => {
    const { service, prisma } = setup();
    prisma.projectJob.findUnique.mockResolvedValue(withProject({ createdAt: new Date(Date.now() - 31 * 60_000) }));
    const res = await requestContext.run({ requestId: 'r', viewAs: { adminId: 'admin-1', targetId: 'acc-me' } }, () => service.get('acc-me', JOB));
    expect(res).toMatchObject({ status: 'failed' });
    expect(prisma.projectJob.updateMany).not.toHaveBeenCalled();
  });

  it('a failed job carries its reason', async () => {
    const { service, prisma } = setup();
    prisma.projectJob.findUnique.mockResolvedValue(withProject({ status: 'failed', error: 'Ce chapitre n’a pas encore de scénario.' }));
    expect(await service.get('acc-me', JOB)).toMatchObject({ status: 'failed', error: 'Ce chapitre n’a pas encore de scénario.', url: null });
  });
});

describe('purgeExpiredProjectJobs (nightly sweep)', () => {
  it('deletes the jobs past the TTL with their files, nothing newer', async () => {
    const now = new Date('2026-12-20T03:00:00Z');
    const prisma = {
      projectJob: {
        findMany: jest.fn().mockResolvedValue([{ id: 'j1', mediaId: 'm1' }, { id: 'j2', mediaId: null }]),
        deleteMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
    };
    const media = { deleteMediaById: jest.fn().mockResolvedValue(undefined) };
    expect(await purgeExpiredProjectJobs(prisma as never, media, now)).toBe(2);
    expect(prisma.projectJob.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { createdAt: { lt: new Date('2026-12-13T03:00:00Z') } }, orderBy: { id: 'asc' } }),
    );
    expect(media.deleteMediaById).toHaveBeenCalledTimes(1);
    expect(media.deleteMediaById).toHaveBeenCalledWith('m1');
    expect(prisma.projectJob.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['j1', 'j2'] } } });
  });
});

describe('purgeOrphanJobMedia (nightly sweep)', () => {
  it('deletes the files a job made but no job holds (a retry after the upload, a lost update)', async () => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValueOnce([{ id: 'm-orphan' }]).mockResolvedValueOnce([]) };
    const media = { deleteMediaById: jest.fn().mockResolvedValue(undefined) };
    expect(await purgeOrphanJobMedia(prisma as never, media)).toBe(1);
    expect(media.deleteMediaById).toHaveBeenCalledWith('m-orphan');
    const sql = (prisma.$queryRaw.mock.calls[0][0] as string[]).join('?');
    expect(sql).toContain(`variants ? 'projectJob'`);
    expect(sql).toContain('NOT EXISTS');
  });

  it('and the uploads of a FAILED import that never became a file', async () => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'm-upload' }]) };
    const media = { deleteMediaById: jest.fn().mockResolvedValue(undefined) };
    expect(await purgeOrphanJobMedia(prisma as never, media)).toBe(1);
    expect(media.deleteMediaById).toHaveBeenCalledWith('m-upload');
    const sql = (prisma.$queryRaw.mock.calls[1][0] as string[]).join('?');
    expect(sql).toContain(`j.format = 'import' AND j.status = 'failed'`);
    expect(sql).toContain('"AssetVersion"');
  });
});
