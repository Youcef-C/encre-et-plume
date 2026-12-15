import { BadRequestException } from '@nestjs/common';
import { ProjectImportService, runImport } from './project-import.service';
import { ExportRefused } from './project-export';

const IMG = (id: string, o: Record<string, unknown> = {}) => ({ id, ownerId: 'acc-me', kind: 'asset', status: 'ready', contentType: 'image/png', width: 1400, height: 1900, size: 50, ...o });
const KEY = '0190a000-0000-7000-8000-00000000c0de';
const FILES = [{ mediaId: 'm1', filename: 'P01.png' }, { mediaId: 'm2', filename: 'P02-03.png' }];
const JOB = { id: 'job-1', format: 'import', status: 'pending', url: null, projectSlug: null, error: null, createdAt: '' };

function setup(media = [IMG('m1'), IMG('m2', { width: 2800, height: 1900 })]) {
  const prisma = {
    media: { findMany: jest.fn().mockResolvedValue(media) },
    projectJob: { findUnique: jest.fn().mockResolvedValue(null) },
  };
  const projects = { create: jest.fn().mockResolvedValue({ id: 'proj-new', slug: 'carnet-de-route', workId: 'w', title: 'Carnet de route' }) };
  const chapters = { create: jest.fn().mockResolvedValue({ id: 'ch-1' }) };
  const jobs = { enqueue: jest.fn().mockResolvedValue(JOB), get: jest.fn().mockResolvedValue({ ...JOB, id: 'job-0' }) };
  const service = new ProjectImportService(prisma as never, projects as never, chapters as never, jobs as never);
  return { service, prisma, projects, chapters, jobs };
}

describe('ProjectImportService (CS-12 « Importer », the request path)', () => {
  it('checks the images, creates the project and chapter 1, and queues the cards as an import job', async () => {
    const { service, projects, chapters, jobs } = setup();
    expect(await service.importProject('acc-me', { title: '  Carnet de route ', files: FILES, idempotencyKey: KEY })).toBe(JOB);
    expect(projects.create).toHaveBeenCalledWith('acc-me', { type: 'manga', title: 'Carnet de route' });
    expect(chapters.create).toHaveBeenCalledWith('acc-me', 'carnet-de-route', { number: 1, targetPages: 2 });
    expect(jobs.enqueue).toHaveBeenCalledWith('acc-me', {
      projectId: 'proj-new',
      resultProjectId: 'proj-new',
      chapterId: 'ch-1',
      format: 'import',
      input: { files: FILES },
      idempotencyKey: KEY,
    });
  });

  it('a retried request (same idempotency key) returns its job: never a second project', async () => {
    const { service, prisma, projects, jobs } = setup();
    prisma.projectJob.findUnique.mockResolvedValue({ id: 'job-0' });
    expect(await service.importProject('acc-me', { title: 'Carnet', files: FILES, idempotencyKey: KEY })).toMatchObject({ id: 'job-0' });
    expect(prisma.projectJob.findUnique).toHaveBeenCalledWith({ where: { requestedById_idempotencyKey: { requestedById: 'acc-me', idempotencyKey: KEY } }, select: { id: true } });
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
