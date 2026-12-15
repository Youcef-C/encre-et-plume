import { BadRequestException } from '@nestjs/common';
import { ProjectImportService, runImport } from './project-import.service';
import { ExportRefused } from './project-export';

const IMG = (id: string, o: Record<string, unknown> = {}) => ({ id, ownerId: 'acc-me', kind: 'asset', status: 'ready', contentType: 'image/png', width: 1400, height: 1900, size: 50, ...o });
const KEY = '0190a000-0000-7000-8000-00000000c0de';
const FILES = [{ mediaId: 'm1', filename: 'P01.png' }, { mediaId: 'm2', filename: 'P02-03.png' }];
const ITEM = (o: Record<string, unknown> = {}) => ({ id: 'job-1', format: 'import', status: 'pending', url: null, projectSlug: null, error: null, createdAt: '', ...o });

function setup(media = [IMG('m1'), IMG('m2', { width: 2800, height: 1900 })]) {
  const tx = {
    chapter: { create: jest.fn().mockResolvedValue({ id: 'ch-1' }) },
    projectJob: { create: jest.fn(({ data }) => Promise.resolve({ id: 'job-1', ...data, status: 'pending', createdAt: new Date() })) },
  };
  const prisma = {
    media: { findMany: jest.fn().mockResolvedValue(media) },
    projectJob: { findUnique: jest.fn().mockResolvedValue(null), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  // CS-1's create runs the caller's writes inside its own transaction (one commit for all).
  const projects = {
    create: jest.fn(async (_a: string, _d: unknown, within?: (t: unknown, p: unknown) => Promise<void>) => {
      await within?.(tx, { projectId: 'proj-new', workId: 'work-new', slug: 'carnet-de-route' });
      return { id: 'proj-new', slug: 'carnet-de-route', workId: 'work-new', title: 'Carnet de route' };
    }),
  };
  const jobs = {
    failSilent: jest.fn().mockResolvedValue(undefined),
    assertRoom: jest.fn().mockResolvedValue(undefined),
    dispatch: jest.fn(async (_a: string, row: { id: string }) => ITEM({ id: row.id })),
    get: jest.fn(async (_a: string, id: string) => ITEM({ id })),
  };
  const service = new ProjectImportService(prisma as never, projects as never, jobs as never);
  return { service, prisma, projects, jobs, tx };
}

describe('ProjectImportService (CS-12 « Importer », the request path)', () => {
  it('checks the images, then writes the project, chapter 1 AND the import job in one transaction, then queues it', async () => {
    const { service, projects, jobs, tx } = setup();
    expect(await service.importProject('acc-me', { title: '  Carnet de route ', files: FILES, idempotencyKey: KEY })).toMatchObject({ id: 'job-1' });
    expect(projects.create).toHaveBeenCalledWith('acc-me', { type: 'manga', title: 'Carnet de route' }, expect.any(Function));
    expect(tx.chapter.create).toHaveBeenCalledWith({ data: { workId: 'work-new', number: 1, title: 'Chapitre 1', targetPages: 2, status: 'draft' }, select: { id: true } });
    expect(tx.projectJob.create).toHaveBeenCalledWith({
      data: { projectId: 'proj-new', resultProjectId: 'proj-new', chapterId: 'ch-1', requestedById: 'acc-me', format: 'import', input: { files: FILES }, idempotencyKey: KEY, heartbeatAt: expect.any(Date) },
    });
    // The queue only after the commit.
    expect(jobs.dispatch.mock.invocationCallOrder[0]).toBeGreaterThan(projects.create.mock.invocationCallOrder[0]!);
  });

  it('the cap is checked BEFORE anything is created: a 429 leaves no project', async () => {
    const { service, projects, jobs } = setup();
    jobs.assertRoom.mockRejectedValue(Object.assign(new Error('Déjà 3 imports en cours'), { status: 429 }));
    await expect(service.importProject('acc-me', { title: 'Carnet', files: FILES, idempotencyKey: KEY })).rejects.toThrow('Déjà 3 imports');
    expect(jobs.failSilent).toHaveBeenCalledWith('acc-me');
    expect(projects.create).not.toHaveBeenCalled();
  });

  it('a concurrent request with the same key loses the unique race: its transaction rolls back and it returns the twin', async () => {
    const { service, prisma, tx, jobs } = setup();
    tx.projectJob.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));
    prisma.projectJob.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'job-twin', status: 'pending' });
    expect(await service.importProject('acc-me', { title: 'Carnet', files: FILES, idempotencyKey: KEY })).toMatchObject({ id: 'job-twin' });
    expect(jobs.dispatch).not.toHaveBeenCalled();
  });

  it('a queue outage (503) keeps the project with its FAILED job; the retry with the same key re-runs that job', async () => {
    const { service, prisma, projects, jobs } = setup();
    jobs.dispatch.mockRejectedValueOnce(Object.assign(new Error('Les imports sont momentanément indisponibles.'), { status: 503 }));
    await expect(service.importProject('acc-me', { title: 'Carnet', files: FILES, idempotencyKey: KEY })).rejects.toThrow('indisponibles');
    expect(projects.create).toHaveBeenCalledTimes(1);

    prisma.projectJob.findUnique.mockResolvedValue({ id: 'job-1', status: 'failed' });
    expect(await service.importProject('acc-me', { title: 'Carnet', files: FILES, idempotencyKey: KEY })).toMatchObject({ id: 'job-1' });
    expect(projects.create).toHaveBeenCalledTimes(1); // never a second project
    expect(prisma.projectJob.updateMany).toHaveBeenCalledWith({
      where: { id: 'job-1', requestedById: 'acc-me', status: 'failed' },
      data: { status: 'pending', error: null, input: { files: FILES }, heartbeatAt: expect.any(Date) },
    });
    expect(jobs.dispatch).toHaveBeenLastCalledWith('acc-me', { id: 'job-1' }, 'imports', { retry: true });
  });

  it('re-running a failed import respects the in-flight cap too (nothing reset, nothing queued past it)', async () => {
    const { service, prisma, jobs } = setup();
    prisma.projectJob.findUnique.mockResolvedValue({ id: 'job-1', status: 'failed' });
    jobs.assertRoom.mockRejectedValue(Object.assign(new Error('Déjà 3 imports en cours'), { status: 429 }));
    await expect(service.importProject('acc-me', { title: 'Carnet', files: FILES, idempotencyKey: KEY })).rejects.toThrow('Déjà 3 imports');
    expect(jobs.failSilent).toHaveBeenCalledWith('acc-me');
    expect(jobs.assertRoom).toHaveBeenCalledWith('acc-me', 'import');
    expect(prisma.projectJob.updateMany).not.toHaveBeenCalled();
    expect(jobs.dispatch).not.toHaveBeenCalled();
  });

  it('a retried request whose job is pending or ready returns it as it is', async () => {
    const { service, prisma, projects, jobs } = setup();
    prisma.projectJob.findUnique.mockResolvedValue({ id: 'job-0', status: 'ready' });
    expect(await service.importProject('acc-me', { title: 'Carnet', files: FILES, idempotencyKey: KEY })).toMatchObject({ id: 'job-0' });
    expect(prisma.projectJob.findUnique).toHaveBeenCalledWith({ where: { requestedById_idempotencyKey: { requestedById: 'acc-me', idempotencyKey: KEY } }, select: { id: true, status: true } });
    expect(jobs.get).toHaveBeenCalledWith('acc-me', 'job-0');
    expect(projects.create).not.toHaveBeenCalled();
  });

  it('checks every image BEFORE creating anything: someone else’s, not ready, not an image, not a planche format', async () => {
    const cases: [Record<string, unknown>[], RegExp][] = [
      [[IMG('m1'), IMG('m2', { ownerId: 'acc-other' })], /P02-03\.png/],
      [[IMG('m1'), IMG('m2', { status: 'pending' })], /P02-03\.png/],
      [[IMG('m1'), IMG('m2', { contentType: 'application/pdf' })], /P02-03\.png/],
      [[IMG('m1', { width: 1000, height: 1000 }), IMG('m2')], /P01\.png.*format d’une planche/],
    ];
    for (const [media, msg] of cases) {
      const { service, projects } = setup(media.filter((m) => m['ownerId'] === 'acc-me') as never);
      const err = await service.importProject('acc-me', { title: 'Carnet', files: FILES, idempotencyKey: KEY }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as Error).message).toMatch(msg);
      expect(projects.create).not.toHaveBeenCalled();
    }
  });

  it('a title and between 1 and 200 images are required', async () => {
    const { service } = setup();
    await expect(service.importProject('acc-me', { title: ' ', files: FILES, idempotencyKey: KEY })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.importProject('acc-me', { title: 'x', files: [], idempotencyKey: KEY })).rejects.toBeInstanceOf(BadRequestException);
    const many = Array.from({ length: 201 }, (_, i) => ({ mediaId: `m${i}`, filename: `${i}.png` }));
    await expect(service.importProject('acc-me', { title: 'x', files: many, idempotencyKey: KEY })).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('runImport (the worker: the cards and files, idempotent)', () => {
  const ROW = { id: 'job-1', projectId: 'proj-new', chapterId: 'ch-1', requestedById: 'acc-me', input: { files: FILES } };
  function prismaFor(existing: string[] = []) {
    const writes: { model: string; data: Record<string, unknown> }[] = [];
    const model = (name: string) => ({
      create: jest.fn(({ data }) => (writes.push({ model: name, data }), Promise.resolve(data))),
      update: jest.fn(({ data }) => (writes.push({ model: `${name}.update`, data }), Promise.resolve(data))),
    });
    const tx = { page: model('page'), asset: model('asset'), assetVersion: model('assetVersion'), assetPageLink: model('assetPageLink'), projectJob: model('projectJob') };
    const prisma = {
      ...tx,
      asset: { ...tx.asset, findMany: jest.fn().mockResolvedValue(existing.map((filename) => ({ filename }))) },
      media: { findMany: jest.fn().mockResolvedValue([IMG('m1'), IMG('m2', { width: 2800, height: 1900, size: 70 })]) },
      $transaction: jest.fn((fn: (t: unknown) => unknown) => fn(tx)),
    };
    return { prisma, writes, tx };
  }

  it('one card per image in order, its file linked as the planche’s Encrage (a double image tags a double page); the last write turns the job ready', async () => {
    const { prisma, writes } = prismaFor();
    await runImport(prisma as never, ROW);
    const pages = writes.filter((w) => w.model === 'page').map((w) => w.data);
    expect(pages.map((p) => [p['title'], p['position'], p['stage'], p['fileTags'], p['chapterId'], p['createdById']])).toEqual([
      ['Page 1', 0, 'scenario', [], 'ch-1', 'acc-me'],
      ['Page 2', 1, 'scenario', ['double'], 'ch-1', 'acc-me'],
    ]);
    const assets = writes.filter((w) => w.model === 'asset').map((w) => w.data);
    expect(assets).toEqual([
      expect.objectContaining({ projectId: 'proj-new', filename: 'P01.png', kind: 'encrage', type: 'dessin', mediaId: 'm1', size: 50, currentVersion: 1 }),
      expect.objectContaining({ filename: 'P02-03.png', mediaId: 'm2', size: 70 }),
    ]);
    expect(pages[0]!['linkedFileIds']).toEqual([assets[0]!['id']]);
    expect(writes.filter((w) => w.model === 'assetVersion').map((w) => w.data['authorId'])).toEqual(['acc-me', 'acc-me']);
    expect(writes.filter((w) => w.model === 'assetPageLink')).toHaveLength(2);
    expect(writes.at(-1)).toEqual({ model: 'projectJob.update', data: { status: 'ready', readyAt: expect.any(Date), error: null } });
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
  });

  it('a retry skips the files already made (by name) and still finishes the job', async () => {
    const { prisma, writes } = prismaFor(['P01.png']);
    await runImport(prisma as never, ROW);
    expect(writes.filter((w) => w.model === 'asset').map((w) => w.data['filename'])).toEqual(['P02-03.png']);
    expect(writes.filter((w) => w.model === 'page').map((w) => w.data['position'])).toEqual([1]);
    const all = prismaFor(['P01.png', 'P02-03.png']);
    await runImport(all.prisma as never, ROW);
    expect(all.writes).toEqual([{ model: 'projectJob.update', data: { status: 'ready', readyAt: expect.any(Date), error: null } }]);
  });

  it('an image that went away since the request is a refusal, not a retry loop', async () => {
    const { prisma } = prismaFor();
    prisma.media.findMany.mockResolvedValue([IMG('m1')]);
    await expect(runImport(prisma as never, ROW)).rejects.toThrow(ExportRefused);
  });
});
