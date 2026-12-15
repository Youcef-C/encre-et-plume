import { BadRequestException } from '@nestjs/common';
import { ProjectImportService } from './project-import.service';

const IMG = (id: string, o: Record<string, unknown> = {}) => ({ id, ownerId: 'acc-me', kind: 'asset', status: 'ready', contentType: 'image/png', width: 1400, height: 1900, ...o });

function setup(media = [IMG('m1'), IMG('m2', { width: 2800, height: 1900 })]) {
  const prisma = { media: { findMany: jest.fn().mockResolvedValue(media) } };
  const projects = { create: jest.fn().mockResolvedValue({ id: 'p', slug: 'carnet-de-route', workId: 'w', title: 'Carnet de route' }) };
  const chapters = { create: jest.fn().mockResolvedValue({ id: 'ch-1' }) };
  let n = 0;
  const pages = { createPage: jest.fn(() => Promise.resolve({ id: `pg-${++n}` })) };
  const assets = { createAsset: jest.fn().mockResolvedValue({}) };
  const service = new ProjectImportService(prisma as never, projects as never, chapters as never, pages as never, assets as never);
  return { service, prisma, projects, chapters, pages, assets };
}
const FILES = [{ mediaId: 'm1', filename: 'P01.png' }, { mediaId: 'm2', filename: 'P02-03.png' }];

describe('ProjectImportService (CS-12 « Importer »)', () => {
  it('creates a manga project whose chapter 1 holds one planche per image, in the given order', async () => {
    const { service, projects, chapters, pages, assets } = setup();
    expect(await service.importProject('acc-me', { title: '  Carnet de route ', files: FILES })).toEqual({ slug: 'carnet-de-route' });
    expect(projects.create).toHaveBeenCalledWith('acc-me', { type: 'manga', title: 'Carnet de route' });
    expect(chapters.create).toHaveBeenCalledWith('acc-me', 'carnet-de-route', { number: 1, targetPages: 2 });
    expect(pages.createPage).toHaveBeenNthCalledWith(1, 'acc-me', 'carnet-de-route', { chapterId: 'ch-1' });
    expect(assets.createAsset).toHaveBeenNthCalledWith(1, 'acc-me', 'carnet-de-route', { mediaId: 'm1', filename: 'P01.png', kind: 'encrage', pageId: 'pg-1' });
    expect(assets.createAsset).toHaveBeenNthCalledWith(2, 'acc-me', 'carnet-de-route', { mediaId: 'm2', filename: 'P02-03.png', kind: 'encrage', pageId: 'pg-2' });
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
      const err = await service.importProject('acc-me', { title: 'Carnet', files: FILES }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as Error).message).toMatch(msg);
      expect(projects.create).not.toHaveBeenCalled();
    }
  });

  it('a title and between 1 and 100 images are required', async () => {
    const { service } = setup();
    await expect(service.importProject('acc-me', { title: ' ', files: FILES })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.importProject('acc-me', { title: 'x', files: [] })).rejects.toBeInstanceOf(BadRequestException);
    const many = Array.from({ length: 101 }, (_, i) => ({ mediaId: `m${i}`, filename: `${i}.png` }));
    await expect(service.importProject('acc-me', { title: 'x', files: many })).rejects.toBeInstanceOf(BadRequestException);
  });
});
