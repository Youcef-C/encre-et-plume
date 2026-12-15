import { BadRequestException, NotFoundException } from '@nestjs/common';
import { NewsService, renderArticleBody, readMinutes } from './news.service';
import type { PrismaService } from '../prisma/prisma.service';

const row = (over: Record<string, unknown> = {}) => ({
  id: 'a1',
  title: 'Live de sortie',
  category: 'evenement',
  excerpt: 'Extrait',
  coverImage: null,
  publishedAt: new Date('2026-06-20T10:00:00Z'),
  createdAt: new Date('2026-06-19T10:00:00Z'),
  body: '**Gras**',
  readMinutes: 4,
  author: { id: 'u1', displayName: 'Rédaction Encre & Plume', avatar: null, profileSlug: 'redaction' },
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

  it('returns the article with rendered html and its linked contest', async () => {
    const contest = { id: 'c1', title: 'Prix', theme: 'Ombre', endsAt: new Date('2026-07-20T00:00:00Z'), prizes: ['Contrat'], href: '/concours' };
    const { service } = build([], row({ contest: { ...contest, publishedAt: new Date() } }));
    const a = await service.get('a1');
    expect(a.bodyHtml).toContain('<strong>Gras</strong>');
    expect(a.contest).toEqual({ ...contest, endsAt: '2026-07-20T00:00:00.000Z' });
    expect(a.author?.displayName).toBe('Rédaction Encre & Plume');
  });
});

describe('renderArticleBody', () => {
  it('strips scripts, event handlers and javascript: links', () => {
    const html = renderArticleBody('<script>alert(1)</script><img src=x onerror=alert(1)>\n\n[x](javascript:alert(1))');
    expect(html).not.toMatch(/<script|onerror|javascript:/i);
  });

  it('keeps headings, lists, quotes, rules and links', () => {
    const html = renderArticleBody('## T\n\n- a\n\n> cite\n\n---\n\n[l](https://e.fr)');
    expect(html).toContain('<h2>T</h2>');
    expect(html).toContain('<ul>');
    expect(html).toContain('<blockquote>');
    expect(html).toContain('<hr');
    expect(html).toContain('href="https://e.fr"');
  });

  it('turns an image with a title into a figure with a caption', () => {
    const html = renderArticleBody('![alt](https://cdn.e.fr/a.png "Légende")');
    expect(html).toContain('<figure>');
    expect(html).toContain('<figcaption>Légende</figcaption>');
  });
});

describe('published row without a date', () => {
  it('falls back to createdAt instead of throwing', async () => {
    const { service } = build([row({ publishedAt: null })]);
    const res = await service.list({});
    expect(res.items[0].publishedAt).toBe('2026-06-19T10:00:00.000Z');
  });
});

describe('links', () => {
  it('keeps rel="noopener noreferrer" on rendered links', () => {
    expect(renderArticleBody('[l](https://e.fr)')).toContain('rel="noopener noreferrer"');
  });
});

describe('readMinutes', () => {
  it('is at least 1 and ~200 words per minute', () => {
    expect(readMinutes('un deux')).toBe(1);
    expect(readMinutes('mot '.repeat(1000))).toBe(5);
  });
});
