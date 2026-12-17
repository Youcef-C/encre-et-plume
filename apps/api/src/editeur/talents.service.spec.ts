import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CREATOR_ACCOUNT_GATE, HAS_CREDIT, editorialCompatibility, talentGate, TalentsService } from './talents.service';
import type { PrismaService } from '../prisma/prisma.service';

const row = (over = {}) => ({
  id: 'c1', slug: 'yuki', name: 'Yuki', avatar: null, city: 'Lyon', roles: ['dessinateur', 'scenariste'],
  tags: ['Seinen', 'noir'], genres: ['Fantastique'], abonnes: 120, growth: 38, completed: 3, total: 41, shortlisted: false, ...over,
});

function build(rows = [row()], editorTags: string[] | null = ['Seinen', 'Josei'], editorialTags: string[] = []) {
  const prisma = {
    shortlistEntry: { upsert: jest.fn().mockResolvedValue({}), deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
    $queryRaw: jest.fn().mockResolvedValue(rows),
    profile: {
      findUnique: jest.fn().mockResolvedValue(editorTags ? { tags: editorTags, editorialTags } : null),
      upsert: jest.fn().mockImplementation(({ update }) => Promise.resolve({ tags: editorTags ?? [], editorialTags: update.editorialTags })),
    },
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
    expect(prisma.profile.findUnique).toHaveBeenCalledWith({ where: { accountId: 'ed1' }, select: { tags: true, editorialTags: true } });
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

  it('Task 33: the compatibility reads the editorial line first, the profile tags only while it is empty', async () => {
    const own = build([row()], ['Seinen', 'Josei'], ['Fantastique', 'Shōjo']);
    expect((await own.service.list('ed1', {})).items[0]?.editorialCompatibility).toBe(50); // Fantastique of 2
    expect(own.prisma.$queryRaw).toHaveBeenCalledTimes(1); // still one statement per page
    const fallback = build([row()], ['Seinen', 'Josei'], []);
    expect((await fallback.service.list('ed1', {})).items[0]?.editorialCompatibility).toBe(50); // Seinen of 2
    const none = build([row()], [], []);
    expect((await none.service.list('ed1', {})).items[0]?.editorialCompatibility).toBeNull();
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
    expect(sql).toContain(`"moderationStatus" = 'visible'`); // AD-4: a revoked work never counts
    expect(sql).toContain(`"audienceRating" <> `); // 18+ never counts
    expect(sql).toContain(`"deletedAt" IS NULL`); // tombstoned accounts out
    expect(sql).toContain(`"UserBlock"`); // blocks and mutes, both directions
    expect(sql).toContain(`a."role" = 'utilisateur'`);
    expect(sql).toContain('ORDER BY abonnes ASC, abonnes DESC, a."id"');
    expect(sql).toContain('LIMIT');
    expect(sql).toContain('WHEN f.now < ?'); // tiny audiences never read 100 % growth
    expect(q.values).toEqual(expect.arrayContaining(['18+', 'ed1', 'Bretagne', 'disponible', 20, 20, 5]));
    expect(sql).not.toContain('Bretagne'); // a value, never interpolated
  });

  it('defaults to growth, descending', () => {
    const { service } = build();
    expect(service.buildQuery('ed1', {}, 1, 20).sql).toContain('ORDER BY growth DESC, abonnes DESC, a."id"');
  });
});

describe('TalentsService shortlist (PE-3)', () => {
  it('maps the per-row shortlisted flag and scopes the flag to the viewer', async () => {
    const { service, prisma } = build([row({ shortlisted: true })]);
    expect((await service.list('ed1', {})).items[0]?.shortlisted).toBe(true);
    const sql = service.buildQuery('ed1', {}, 1, 20).sql;
    expect(sql).toContain('"ShortlistEntry"');
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1); // still one statement per page
  });

  it('the shortlist view keeps every radar gate and only the viewer own entries', () => {
    const { service } = build();
    const q = service.buildQuery('ed1', {}, 1, 20, { shortlistOnly: true });
    expect(q.sql).toContain('"UserBlock"');
    expect(q.sql).toMatch(/a\."id" IN \(SELECT "talentId" FROM "ShortlistEntry" WHERE "editorId" = \?/);
    expect(q.values).toContain('ed1');
  });

  it('add answers 404 for a talent that is not radar-eligible, and writes nothing', async () => {
    const { service, prisma } = build([{ ok: false }] as never);
    await expect(service.addToShortlist('ed1', 'x')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.shortlistEntry.upsert).not.toHaveBeenCalled();
  });

  it('the eligibility check is one targeted EXISTS on the radar gates, not the ranked page', () => {
    const { service } = build();
    const q = service.eligibilityQuery('ed1', 'c1');
    expect(q.sql).toContain('SELECT EXISTS');
    for (const gate of [`"retiredAt" IS NULL`, `"publishedAt" IS NOT NULL`, `"audienceRating" <> `, `"deletedAt" IS NULL`, `"UserBlock"`, `a."role" = 'utilisateur'`, `"Follow"`]) {
      expect(q.sql).toContain(gate);
    }
    for (const rankOnly of ['LIMIT', 'OVER ()', 'GROUP BY', 'ORDER BY']) expect(q.sql).not.toContain(rankOnly);
    expect(q.values).toEqual(expect.arrayContaining(['c1', 'ed1', '18+']));
  });

  it('add is an idempotent upsert on the editor + talent pair', async () => {
    const { service, prisma } = build([{ ok: true }] as never);
    await service.addToShortlist('ed1', 'c1');
    await service.addToShortlist('ed1', 'c1');
    expect(prisma.shortlistEntry.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { editorId_talentId: { editorId: 'ed1', talentId: 'c1' } }, update: {} }),
    );
  });

  it('remove only touches the caller entries and is idempotent', async () => {
    const { service, prisma } = build();
    await service.removeFromShortlist('ed1', 'c1');
    expect(prisma.shortlistEntry.deleteMany).toHaveBeenCalledWith({ where: { editorId: 'ed1', talentId: 'c1' } });
  });
});

describe('TalentsService editorial line (Task 33)', () => {
  it('reads the viewer own line and profile tags; empty without a profile', async () => {
    const { service, prisma } = build([], ['Seinen'], ['Josei']);
    expect(await service.editorialLine('ed1')).toEqual({ tags: ['Josei'], profileTags: ['Seinen'] });
    expect(prisma.profile.findUnique).toHaveBeenCalledWith({ where: { accountId: 'ed1' }, select: { tags: true, editorialTags: true } });
    expect(await build([], null).service.editorialLine('ed1')).toEqual({ tags: [], profileTags: [] });
  });

  it('stores the canonical fr labels, deduped, on the viewer own profile', async () => {
    const { service, prisma } = build([], ['Seinen']);
    const r = await service.setEditorialLine('ed1', ['seinen', 'Shonen', 'SEINEN', 'Adventure']);
    expect(prisma.profile.upsert).toHaveBeenCalledWith({
      where: { accountId: 'ed1' },
      create: { accountId: 'ed1', editorialTags: ['Seinen', 'Shōnen', 'Aventure'] },
      update: { editorialTags: ['Seinen', 'Shōnen', 'Aventure'] },
      select: { tags: true, editorialTags: true },
    });
    expect(r).toEqual({ tags: ['Seinen', 'Shōnen', 'Aventure'], profileTags: ['Seinen'] });
  });

  it('refuses a value outside the vocabulary with a French 400, and writes nothing', async () => {
    const { service, prisma } = build();
    const err = await service.setEditorialLine('ed1', ['Seinen', 'roman-photo']).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).message).toBe('Choisissez les genres et étiquettes dans la liste proposée.');
    expect(prisma.profile.upsert).not.toHaveBeenCalled();
  });

  it('an empty line is allowed (the radar falls back to the profile tags)', async () => {
    const { service, prisma } = build();
    await service.setEditorialLine('ed1', []);
    expect(prisma.profile.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: { editorialTags: [] } }));
  });
});

describe('the radar gates, shared with the trends page (Task 34)', () => {
  it('one talent gate: the eligibility check uses it whole, the ranked page its account part', () => {
    const { service } = build();
    const gate = talentGate('ed1');
    expect(service.eligibilityQuery('ed1', 'c1').sql).toContain(gate.sql);
    for (const part of [CREATOR_ACCOUNT_GATE.sql, HAS_CREDIT.sql, '"UserBlock"', '"Follow"']) expect(gate.sql).toContain(part);
    expect(gate.values).toContain('ed1');
    expect(service.buildQuery('ed1', {}, 1, 20).sql).toContain(CREATOR_ACCOUNT_GATE.sql);
  });

  it('the creator part takes no viewer, so an aggregate can use it alone', () => {
    expect(CREATOR_ACCOUNT_GATE.sql).not.toContain('"UserBlock"');
    expect(CREATOR_ACCOUNT_GATE.values).toEqual([['scenariste', 'dessinateur']]);
    expect(HAS_CREDIT.sql).not.toContain('"UserBlock"');
  });
});
