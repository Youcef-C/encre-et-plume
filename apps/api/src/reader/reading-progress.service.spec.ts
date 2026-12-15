import { NotFoundException } from '@nestjs/common';
import { ReadingProgressService } from './reading-progress.service';
import { PrismaService } from '../prisma/prisma.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';

describe('ReadingProgressService', () => {
  let service: ReadingProgressService;
  let prisma: {
    work: { findFirst: jest.Mock };
    chapter: { findFirst: jest.Mock; };
    readingProgress: { upsert: jest.Mock };
  };

  beforeEach(() => {
    prisma = {
      work: { findFirst: jest.fn().mockResolvedValue({ id: 'w1' }) },
      chapter: { findFirst: jest.fn().mockResolvedValue({ id: 'c1', workId: 'w1' }) },
      readingProgress: { upsert: jest.fn().mockResolvedValue(undefined) },
    };
    service = new ReadingProgressService(prisma as unknown as PrismaService);
  });

  it('throws 404 when the work/chapter is unknown', async () => {
    prisma.chapter.findFirst.mockResolvedValue(null);

    await expect(service.save('acc-1', { workSlug: 'inconnu', chapterNumber: 99, page: 1 })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.readingProgress.upsert).not.toHaveBeenCalled();
  });

  it('AD-4: only a public work records progress', async () => {
    prisma.work.findFirst.mockResolvedValue(null);
    await expect(service.save('acc-1', { workSlug: 'revoquee', chapterNumber: 1, page: 1 })).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.work.findFirst.mock.calls.at(-1)[0].where).toEqual({ slug: 'revoquee', ...PUBLIC_CONTENT });
  });

  it('upserts on [accountId, chapterId] with the given page', async () => {
    await service.save('acc-1', { workSlug: 'lames-de-brume', chapterNumber: 1, page: 12 });

    expect(prisma.readingProgress.upsert).toHaveBeenCalledWith({
      where: { accountId_chapterId: { accountId: 'acc-1', chapterId: 'c1' } },
      create: { accountId: 'acc-1', chapterId: 'c1', workId: 'w1', page: 12 },
      update: { page: 12 },
    });
  });
});

describe('ReadingProgressService.markRead (DR-3 « Marquer comme lu »)', () => {
  it('saves the last page of the latest released chapter of a public work', async () => {
    const prisma = {
      work: { findFirst: jest.fn().mockResolvedValue({ id: 'w1', format: 'Manga' }) },
      chapter: { findFirst: jest.fn().mockResolvedValue({ id: 'c7', prose: null, _count: { pages: 18 } }) },
      readingProgress: { upsert: jest.fn().mockResolvedValue(undefined) },
    };
    await new ReadingProgressService(prisma as unknown as PrismaService).markRead('acc-1', 'lames-de-brume');
    expect(prisma.work.findFirst).toHaveBeenCalledWith({ where: { slug: 'lames-de-brume', ...PUBLIC_CONTENT }, select: { id: true, format: true } });
    expect(prisma.chapter.findFirst).toHaveBeenCalledWith({
      where: { workId: 'w1', status: 'published', publishAt: { lte: expect.any(Date) } },
      orderBy: { number: 'desc' },
      select: { id: true, prose: true, _count: { select: { pages: true } } },
    });
    expect(prisma.readingProgress.upsert).toHaveBeenCalledWith({
      where: { accountId_chapterId: { accountId: 'acc-1', chapterId: 'c7' } },
      create: { accountId: 'acc-1', chapterId: 'c7', workId: 'w1', page: 18 },
      update: { page: 18 },
    });
  });

  it('404s on a non-public work or one with nothing released yet', async () => {
    const prisma = {
      work: { findFirst: jest.fn().mockResolvedValue(null) },
      chapter: { findFirst: jest.fn().mockResolvedValue(null) },
      readingProgress: { upsert: jest.fn() },
    };
    const service = new ReadingProgressService(prisma as unknown as PrismaService);
    await expect(service.markRead('acc-1', 'revoquee')).rejects.toBeInstanceOf(NotFoundException);
    prisma.work.findFirst.mockResolvedValue({ id: 'w1', format: 'Manga' });
    await expect(service.markRead('acc-1', 'vide')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.readingProgress.upsert).not.toHaveBeenCalled();
  });
});

describe('ReadingProgressService reading direction (DR-4, per reader and per work)', () => {
  const make = () => ({
    work: { findFirst: jest.fn().mockResolvedValue({ id: 'w1' }) },
    workPreference: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn().mockResolvedValue({}) },
  });

  it('reads the reader’s own choice for a public work (null when none)', async () => {
    const prisma = make();
    const service = new ReadingProgressService(prisma as unknown as PrismaService);
    expect(await service.getDirection('acc-1', 'lames-de-brume')).toEqual({ direction: null });
    expect(prisma.work.findFirst).toHaveBeenCalledWith({ where: { slug: 'lames-de-brume', ...PUBLIC_CONTENT }, select: { id: true } });
    prisma.workPreference.findUnique.mockResolvedValue({ readingDirection: 'ltr' });
    expect(await service.getDirection('acc-1', 'lames-de-brume')).toEqual({ direction: 'ltr' });
    expect(prisma.workPreference.findUnique).toHaveBeenLastCalledWith({ where: { accountId_workId: { accountId: 'acc-1', workId: 'w1' } }, select: { readingDirection: true } });
  });

  it('stores the choice on the reader’s work preference row', async () => {
    const prisma = make();
    await new ReadingProgressService(prisma as unknown as PrismaService).setDirection('acc-1', 'lames-de-brume', 'rtl');
    expect(prisma.workPreference.upsert).toHaveBeenCalledWith({
      where: { accountId_workId: { accountId: 'acc-1', workId: 'w1' } },
      create: { accountId: 'acc-1', workId: 'w1', readingDirection: 'rtl' },
      update: { readingDirection: 'rtl' },
    });
  });

  it('404s on a non-public work', async () => {
    const prisma = make();
    prisma.work.findFirst.mockResolvedValue(null);
    const service = new ReadingProgressService(prisma as unknown as PrismaService);
    await expect(service.getDirection('acc-1', 'x')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.setDirection('acc-1', 'x', 'ltr')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.workPreference.upsert).not.toHaveBeenCalled();
  });
});
