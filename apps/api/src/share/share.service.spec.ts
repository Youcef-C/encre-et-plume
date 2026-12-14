import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ShareService, loadShareCards } from './share.service';
import type { PrismaService } from '../prisma/prisma.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';

const work = { id: 'w1', slug: 'kuro', title: 'Kuro', synopsis: 'Une histoire.', coverImage: '/c.jpg', publishedAt: new Date() };

function build(over: { work?: unknown; illustration?: unknown; chapter?: unknown } = {}) {
  const prisma = {
    work: { findFirst: jest.fn().mockResolvedValue('work' in over ? over.work : work) },
    illustration: { findFirst: jest.fn().mockResolvedValue('illustration' in over ? over.illustration : null) },
    chapter: { findFirst: jest.fn().mockResolvedValue('chapter' in over ? over.chapter : null) },
  };
  return { prisma, service: new ShareService(prisma as unknown as PrismaService) };
}

describe('ShareService.getShare', () => {
  it('returns the public work url and metadata', async () => {
    const m = await build().service.getShare('work', 'w1');
    expect(m).toEqual({ url: 'http://localhost:3000/oeuvre/kuro', title: 'Kuro', description: 'Une histoire.', imageUrl: '/c.jpg' });
  });

  it('only looks up published work', async () => {
    const { prisma, service } = build();
    await service.getShare('work', 'w1');
    expect(prisma.work.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'w1', ...PUBLIC_CONTENT } }));
  });

  it('shares an illustration by its page', async () => {
    const { service } = build({ illustration: { id: 'i1', title: 'Nuit', description: null, image: '/n.jpg', artistName: 'Théo' } });
    const m = await service.getShare('illustration', 'i1');
    expect(m.url).toBe('http://localhost:3000/illustration/i1');
    expect(m.description).toBe('Illustration de Théo');
  });

  it('a chapter link carries the work synopsis, never the chapter prose (premium stays gated)', async () => {
    const { service } = build({ chapter: { number: 3, title: 'Départ', coverImage: null, premium: true, prose: 'SECRET', work } });
    const m = await service.getShare('chapter', 'c1');
    expect(m.url).toBe('http://localhost:3000/lecteur/kuro?chapitre=3');
    expect(m.title).toBe('Kuro, chapitre 3 : Départ');
    expect(JSON.stringify(m)).not.toContain('SECRET');
    expect(m.imageUrl).toBe('/c.jpg');
  });

  it('404s unknown or unpublished targets, 400s a bad type', async () => {
    await expect(build({ work: null }).service.getShare('work', 'x')).rejects.toThrow(NotFoundException);
    await expect(build().service.getShare('nope', 'x')).rejects.toThrow(BadRequestException);
  });

  it('applies the published filters to illustrations and chapters', async () => {
    const { prisma, service } = build({ illustration: { id: 'i1', title: 'N', description: null, image: null, artistName: 'T' }, chapter: { number: 1, title: null, coverImage: null, work } });
    await service.getShare('illustration', 'i1');
    await service.getShare('chapter', 'c1');
    expect(prisma.illustration.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'i1', ...PUBLIC_CONTENT } }));
    expect(prisma.chapter.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'c1', status: 'published', work: { ...PUBLIC_CONTENT } } }),
    );
  });

  it('404s an unpublished illustration or chapter', async () => {
    await expect(build({ illustration: null }).service.getShare('illustration', 'x')).rejects.toThrow(NotFoundException);
    await expect(build({ chapter: null }).service.getShare('chapter', 'x')).rejects.toThrow(NotFoundException);
  });
});

describe('loadShareCards', () => {
  it('queries nothing when no row is a share', async () => {
    const { prisma } = build();
    expect((await loadShareCards(prisma as never, [{ id: 'a' }, { id: 'b', shareRef: null }])).size).toBe(0);
    expect(prisma.work.findFirst).not.toHaveBeenCalled();
  });

  it('gives no card to a target that is no longer public', async () => {
    const { prisma } = build({ work: null });
    expect((await loadShareCards(prisma as never, [{ id: 'a', shareRef: { targetType: 'work', targetId: 'w' } }])).size).toBe(0);
  });
});
