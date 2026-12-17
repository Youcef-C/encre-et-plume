import { BadRequestException, NotFoundException } from '@nestjs/common';
import { NewsService } from './news.service';
import type { PrismaService } from '../prisma/prisma.service';

const row = (over: Record<string, unknown> = {}) => ({
  id: 'a1',
  title: 'Live de sortie',
  category: 'evenement',
  excerpt: 'Extrait',
  coverImage: null,
  publishedAt: new Date('2026-06-20T10:00:00Z'),
  createdAt: new Date('2026-06-19T10:00:00Z'),
  body: '<p><strong>Gras</strong></p><div data-video-provider="youtube" data-video-id="dQw4w9WgXcQ"></div>',
  readMinutes: 4,
  author: { id: 'u1', displayName: 'Modération Encre & Plume', avatar: null, profileSlug: 'redaction' },
  contest: null,
  ...over,
});

function build(rows: unknown[] = [], one: unknown = null) {
  const prisma = { article: { findMany: jest.fn().mockResolvedValue(rows), findFirst: jest.fn().mockResolvedValue(one) } };
  return { prisma, service: new NewsService(prisma as unknown as PrismaService) };
}

describe('NewsService.list', () => {
  it('only reads published articles, newest first, one extra row to detect the next page', async () => {
    const { service, prisma } = build([row()]);
    await service.list({ limit: 2 });
    expect(prisma.article.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'published' },
        orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
        take: 3,
      }),
    );
  });

  it('maps the url slug a-chaud to the a_chaud category', async () => {
    const { service, prisma } = build();
    await service.list({ category: 'a-chaud' });
    expect(prisma.article.findMany.mock.calls[0][0].where).toEqual({ status: 'published', category: 'a_chaud' });
  });

  it('rejects an unknown category', async () => {
    await expect(build().service.list({ category: 'nope' })).rejects.toThrow(BadRequestException);
  });

  it('returns nextCursor = last kept id when there is another page', async () => {
    const { service } = build([row({ id: 'a' }), row({ id: 'b' }), row({ id: 'c' })]);
    const res = await service.list({ limit: 2 });
    expect(res.items.map((i) => i.id)).toEqual(['a', 'b']);
    expect(res.nextCursor).toBe('b');
  });

  it('has no nextCursor on the last page and exposes no body', async () => {
    const { service } = build([row()]);
    const res = await service.list({});
    expect(res.nextCursor).toBeNull();
    expect(res.items[0]).not.toHaveProperty('body');
    expect(res.items[0].publishedAt).toBe('2026-06-20T10:00:00.000Z');
  });
});

describe('NewsService.get', () => {
  it('404s a draft or unknown article (query is published-only)', async () => {
    const { service, prisma } = build([], null);
    await expect(service.get('a1')).rejects.toThrow(NotFoundException);
    expect(prisma.article.findFirst.mock.calls[0][0].where).toEqual({ id: 'a1', status: 'published' });
  });

  it('hides the sidebar of a draft contest', async () => {
    const { service } = build([], row({ contest: { id: 'c1', title: 'Prix', theme: null, endsAt: null, prizes: [], href: '/concours', publishedAt: null } }));
    expect((await service.get('a1')).contest).toBeNull();
  });

  it('returns the stored (already sanitized) html as is, and its linked contest', async () => {
    const contest = { id: 'c1', title: 'Prix', theme: 'Ombre', endsAt: new Date('2026-07-20T00:00:00Z'), prizes: ['Contrat'], href: '/concours' };
    const { service } = build([], row({ contest: { ...contest, publishedAt: new Date() } }));
    const a = await service.get('a1');
    expect(a.bodyHtml).toBe('<p><strong>Gras</strong></p><div data-video-provider="youtube" data-video-id="dQw4w9WgXcQ"></div>');
    expect(a.contest).toEqual({ ...contest, endsAt: '2026-07-20T00:00:00.000Z' });
    expect(a.author?.displayName).toBe('Modération Encre & Plume');
  });
});

describe('published row without a date', () => {
  it('falls back to createdAt instead of throwing', async () => {
    const { service } = build([row({ publishedAt: null })]);
    const res = await service.list({});
    expect(res.items[0].publishedAt).toBe('2026-06-19T10:00:00.000Z');
  });
});
