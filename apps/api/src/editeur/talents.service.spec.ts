import { editorialCompatibility, TalentsService } from './talents.service';
import type { PrismaService } from '../prisma/prisma.service';

const row = (over = {}) => ({
  id: 'c1', slug: 'yuki', name: 'Yuki', avatar: null, city: 'Lyon', roles: ['dessinateur', 'scenariste'],
  tags: ['Seinen', 'noir'], genres: ['Fantastique'], abonnes: 120, growth: 38, completed: 3, total: 41, ...over,
});

function build(rows = [row()], editorTags: string[] | null = ['Seinen', 'Josei']) {
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue(rows),
    profile: { findUnique: jest.fn().mockResolvedValue(editorTags ? { tags: editorTags } : null) },
  };
  return { prisma, service: new TalentsService(prisma as unknown as PrismaService) };
}

describe('editorialCompatibility', () => {
  it('is the share of the editorial line the creator covers, case-insensitive', () => {
    expect(editorialCompatibility(['Seinen', 'Josei'], ['seinen', 'noir'])).toBe(50);
    expect(editorialCompatibility(['Seinen'], ['Seinen'])).toBe(100);
    expect(editorialCompatibility(['Seinen'], [])).toBe(0);
  });
  it('is null when the editor declared no line', () => {
    expect(editorialCompatibility([], ['Seinen'])).toBeNull();
  });
});

describe('TalentsService (PE-2)', () => {
  it('maps a row to the contract and reads the editor line from their own profile', async () => {
    const { service, prisma } = build();
    const r = await service.list('ed1', {});
    expect(prisma.profile.findUnique).toHaveBeenCalledWith({ where: { accountId: 'ed1' }, select: { tags: true } });
    expect(r).toEqual({
      total: 41, page: 1, pageSize: 20,
      items: [{
        creatorId: 'c1', slug: 'yuki', name: 'Yuki', avatar: null, role: 'dessinateur', city: 'Lyon', abonnes: 120,
        growth30d: 38, completedWorks: 3, editorialCompatibility: 50, shortlisted: false,
      }],
    });
  });

  it('null compatibility when the editor has no profile; empty page gives total 0', async () => {
    const { service } = build([], null);
    expect(await service.list('ed1', {})).toMatchObject({ items: [], total: 0 });
    const b = build([row()], null);
    expect((await b.service.list('ed1', {})).items[0]?.editorialCompatibility).toBeNull();
  });

  it('clamps page and pageSize leniently', async () => {
    const { service } = build();
    expect(await service.list('ed1', {}, 'abc', '9999')).toMatchObject({ page: 1, pageSize: 50 });
    expect(await service.list('ed1', {}, '3', '0')).toMatchObject({ page: 3, pageSize: 20 });
  });

  it('the statement applies every visibility gate and binds filters as parameters', () => {
    const { service } = build();
    const q = service.buildQuery('ed1', { genre: 'seinen', region: 'Bretagne', dispoSignature: 'disponible', sort: 'abonnes', order: 'asc' }, 2, 20);
    const sql = q.sql;
    expect(sql).toContain(`"retiredAt" IS NULL`); // credits: current only
    expect(sql).toContain(`"publishedAt" IS NOT NULL`); // published only
    expect(sql).toContain(`"audienceRating" <> `); // 18+ never counts
    expect(sql).toContain(`"deletedAt" IS NULL`); // tombstoned accounts out
    expect(sql).toContain(`"UserBlock"`); // blocks and mutes, both directions
    expect(sql).toContain(`a."role" = 'utilisateur'`);
    expect(sql).toContain('ORDER BY abonnes ASC, abonnes DESC, a."id"');
    expect(sql).toContain('LIMIT');
    expect(sql).toContain('WHEN f.now >= ?'); // tiny audiences never read 100 % growth
    expect(q.values).toEqual(expect.arrayContaining(['18+', 'ed1', 'Bretagne', 'disponible', 20, 20, 5]));
    expect(sql).not.toContain('Bretagne'); // a value, never interpolated
  });

  it('defaults to growth, descending', () => {
    const { service } = build();
    expect(service.buildQuery('ed1', {}, 1, 20).sql).toContain('ORDER BY growth DESC, abonnes DESC, a."id"');
  });
});
