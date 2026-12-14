import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ShareService } from './share.service';
import type { PrismaService } from '../prisma/prisma.service';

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
    expect(prisma.work.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'w1', publishedAt: { not: null } } }));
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
});
