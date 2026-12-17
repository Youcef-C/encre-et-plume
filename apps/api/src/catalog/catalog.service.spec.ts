import { rightsAllowWhere } from '../projects/rights';
import type { CatalogQuery } from '@encre-et-plume/shared';
import { CATALOG_PAGE_SIZE, GENRES } from '@encre-et-plume/shared';
import { CatalogService } from './catalog.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';

const MATURE_FR = GENRES.filter((g) => g.mature).map((g) => g.fr);

const WORK_ROW = (overrides: Partial<Record<string, unknown>> = {}) => ({
  id: 'w1',
  slug: 'lames-de-brume',
  title: 'Lames de Brume',
  coverImage: null,
  genre: 'Seinen',
  meta: 'Camille R. × Yuki M. · 20 ch.',
  likeCount: 3400,
  weeklyLikeDelta: 545,
  priorWeekLikeDelta: 500,
  featuredRank: 1,
  createdAt: new Date('2026-01-01'),
  themes: ['Action'],
  format: 'Manga',
  language: 'Français',
  audienceRating: 'Tous publics',
  complete: true,
  chapterCount: 12,
  ratingAvg: 4.2,
  publishedAt: new Date('2026-06-01'),
  ...overrides,
});

// The `q` facet must still find a work by its AUTHOR's name. That used to work only because the
// author was baked into the dropped `Work.meta` string — it now matches through the WorkCreator
// relation, and this is the shape that keeps the capability from disappearing silently.
const CREATOR_NAME_MATCH = (q: string) => ({
  creators: { some: { account: { displayName: { contains: q, mode: 'insensitive' } } } },
});

const EMPTY_QUERY: CatalogQuery = {
  genre: [],
  format: [],
  public: [],
  langue: [],
  tri: 'populaires',
  page: 1,
};

describe('CatalogService', () => {
  let service: CatalogService;
  let prisma: {
    work: { findMany: jest.Mock; count: jest.Mock };
    contest: { findMany: jest.Mock };
    editorPick: { findMany: jest.Mock };
  };
  let redis: { get: jest.Mock; set: jest.Mock };

  beforeEach(() => {
    prisma = {
      work: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      contest: { findMany: jest.fn().mockResolvedValue([]) },
      editorPick: { findMany: jest.fn().mockResolvedValue([]) },
    };
    redis = { get: jest.fn().mockResolvedValue(null), set: jest.fn().mockResolvedValue(undefined) };
    service = new CatalogService(prisma as unknown as PrismaService, redis as unknown as RedisService);
  });

  it('only returns published works (publishedAt not null)', async () => {
    await service.findWorks(EMPTY_QUERY);

    const where = prisma.work.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject(PUBLIC_CONTENT);
  });

  it('genre facet: maps ids to fr labels, matches a work via genre OR themes (round-2 rule)', async () => {
    await service.findWorks({ ...EMPTY_QUERY, genre: ['seinen', 'shonen'] });

    const where = prisma.work.findMany.mock.calls[0][0].where;
    expect(where.AND).toEqual([{ OR: [{ genre: { in: ['Seinen', 'Shōnen'] } }, { themes: { hasSome: ['Seinen', 'Shōnen'] } }] }]);
  });

  it('genre facet: a work matches via its themes even when its genre column differs', async () => {
    // 'adventure' -> fr 'Aventure'; WORK_ROW's genre is 'Seinen' but themes includes 'Action' —
    // override themes to 'Aventure' to simulate a genre-via-theme match, and confirm it flows through.
    prisma.work.findMany.mockResolvedValue([WORK_ROW({ genre: 'Seinen', themes: ['Aventure'] })]);

    const result = await service.findWorks({ ...EMPTY_QUERY, genre: ['adventure'] });

    const where = prisma.work.findMany.mock.calls[0][0].where;
    expect(where.AND).toEqual([{ OR: [{ genre: { in: ['Aventure'] } }, { themes: { hasSome: ['Aventure'] } }] }]);
    expect(result.items).toHaveLength(1);
  });

  it('format facet: OR-in', async () => {
    await service.findWorks({ ...EMPTY_QUERY, format: ['Manga', 'Roman'] });

    const where = prisma.work.findMany.mock.calls[0][0].where;
    expect(where.format).toEqual({ in: ['Manga', 'Roman'] });
  });

  it('langue facet: OR-in', async () => {
    await service.findWorks({ ...EMPTY_QUERY, langue: ['Français', 'English'] });

    const where = prisma.work.findMany.mock.calls[0][0].where;
    expect(where.language).toEqual({ in: ['Français', 'English'] });
  });

  it('public=[] (empty/default "Tous public"): no filter applied', async () => {
    await service.findWorks({ ...EMPTY_QUERY, public: [] });

    const where = prisma.work.findMany.mock.calls[0][0].where;
    expect(where.audienceRating).toBeUndefined();
    expect(where.AND).toBeUndefined();
  });

  it('public=[18plus] only: scalar filter on audienceRating', async () => {
    await service.findWorks({ ...EMPTY_QUERY, public: ['18plus'] });

    const where = prisma.work.findMany.mock.calls[0][0].where;
    expect(where.audienceRating).toBe('18+');
    expect(where.AND).toBeUndefined();
  });

  it('public=[mature] only: OR group over genre/themes for vocabulary entries with mature:true', async () => {
    await service.findWorks({ ...EMPTY_QUERY, public: ['mature'] });

    const where = prisma.work.findMany.mock.calls[0][0].where;
    expect(where.AND).toEqual([{ OR: [{ genre: { in: MATURE_FR } }, { themes: { hasSome: MATURE_FR } }] }]);
  });

  it('public=[mature,18plus] both selected (round-2b): single OR-group combining mature genre/themes OR audienceRating 18+', async () => {
    await service.findWorks({ ...EMPTY_QUERY, public: ['mature', '18plus'] });

    const where = prisma.work.findMany.mock.calls[0][0].where;
    expect(where.audienceRating).toBeUndefined(); // not a scalar filter when combined with mature
    expect(where.AND).toEqual([{ OR: [{ genre: { in: MATURE_FR } }, { themes: { hasSome: MATURE_FR } }, { audienceRating: '18+' }] }]);
  });

  it('combines genre + format + public=[mature] + q with AND (each OR-group nested inside a top-level AND)', async () => {
    await service.findWorks({ ...EMPTY_QUERY, genre: ['seinen'], format: ['Manga'], public: ['mature'], q: 'brume' });

    const where = prisma.work.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject(PUBLIC_CONTENT);
    expect(where.format).toEqual({ in: ['Manga'] });
    expect(where.AND).toEqual([
      { OR: [{ genre: { in: ['Seinen'] } }, { themes: { hasSome: ['Seinen'] } }] },
      { OR: [{ genre: { in: MATURE_FR } }, { themes: { hasSome: MATURE_FR } }] },
      { OR: [{ title: { contains: 'brume', mode: 'insensitive' } }, CREATOR_NAME_MATCH('brume')] },
    ]);
  });

  it('statut=complete -> complete: true', async () => {
    await service.findWorks({ ...EMPTY_QUERY, statut: 'complete' });
    expect(prisma.work.findMany.mock.calls[0][0].where.complete).toBe(true);
  });

  it('statut=en-cours -> complete: false', async () => {
    await service.findWorks({ ...EMPTY_QUERY, statut: 'en-cours' });
    expect(prisma.work.findMany.mock.calls[0][0].where.complete).toBe(false);
  });

  it('longueur=oneshot -> chapterCount equals 1', async () => {
    await service.findWorks({ ...EMPTY_QUERY, longueur: 'oneshot' });
    expect(prisma.work.findMany.mock.calls[0][0].where.chapterCount).toEqual({ equals: 1 });
  });

  it('longueur=court -> chapterCount 2-15', async () => {
    await service.findWorks({ ...EMPTY_QUERY, longueur: 'court' });
    expect(prisma.work.findMany.mock.calls[0][0].where.chapterCount).toEqual({ gte: 2, lte: 15 });
  });

  it('longueur=long -> chapterCount >= 16', async () => {
    await service.findWorks({ ...EMPTY_QUERY, longueur: 'long' });
    expect(prisma.work.findMany.mock.calls[0][0].where.chapterCount).toEqual({ gte: 16 });
  });

  it('q alone -> single OR-group (title/meta contains, case-insensitive) nested in AND', async () => {
    await service.findWorks({ ...EMPTY_QUERY, q: 'brume' });

    const where = prisma.work.findMany.mock.calls[0][0].where;
    expect(where.AND).toEqual([
      { OR: [{ title: { contains: 'brume', mode: 'insensitive' } }, CREATOR_NAME_MATCH('brume')] },
    ]);
  });

  it('tri=populaires -> orderBy likeCount desc, id asc', async () => {
    await service.findWorks({ ...EMPTY_QUERY, tri: 'populaires' });
    expect(prisma.work.findMany.mock.calls[0][0].orderBy).toEqual([{ likeCount: 'desc' }, { id: 'asc' }]);
  });

  it('tri=nouveautes -> orderBy publishedAt desc, id asc', async () => {
    await service.findWorks({ ...EMPTY_QUERY, tri: 'nouveautes' });
    expect(prisma.work.findMany.mock.calls[0][0].orderBy).toEqual([{ publishedAt: 'desc' }, { id: 'asc' }]);
  });

  it('tri=mieux-notees -> orderBy ratingAvg desc, id asc', async () => {
    await service.findWorks({ ...EMPTY_QUERY, tri: 'mieux-notees' });
    expect(prisma.work.findMany.mock.calls[0][0].orderBy).toEqual([{ ratingAvg: 'desc' }, { id: 'asc' }]);
  });

  it('paginates: skip/take from page, and counts total with the same where', async () => {
    prisma.work.count.mockResolvedValue(25);

    await service.findWorks({ ...EMPTY_QUERY, page: 3, genre: ['seinen'] });

    const findManyArgs = prisma.work.findMany.mock.calls[0][0];
    expect(findManyArgs.skip).toBe((3 - 1) * CATALOG_PAGE_SIZE);
    expect(findManyArgs.take).toBe(CATALOG_PAGE_SIZE);

    const countArgs = prisma.work.count.mock.calls[0][0];
    expect(countArgs.where).toEqual(findManyArgs.where);
  });

  it('returns total/page/pageSize/totalPages from the count', async () => {
    prisma.work.count.mockResolvedValue(25);

    const result = await service.findWorks({ ...EMPTY_QUERY, page: 2 });

    expect(result.total).toBe(25);
    expect(result.page).toBe(2);
    expect(result.pageSize).toBe(CATALOG_PAGE_SIZE);
    expect(result.totalPages).toBe(Math.ceil(25 / CATALOG_PAGE_SIZE));
  });

  it('maps rows to CatalogWorkCard', async () => {
    prisma.work.findMany.mockResolvedValue([WORK_ROW()]);
    prisma.work.count.mockResolvedValue(1);

    const result = await service.findWorks(EMPTY_QUERY);

    expect(result.items).toEqual([
      {
        id: 'w1',
        slug: 'lames-de-brume',
        title: 'Lames de Brume',
        genre: 'Seinen',
        chapterCount: 12,
        likeCount: 3400,
        complete: true,
        format: 'Manga',
        cover: null,
        is18plus: false,
      },
    ]);
  });

  it('DR-10: maps is18plus true when audienceRating is 18+', async () => {
    prisma.work.findMany.mockResolvedValue([WORK_ROW({ audienceRating: '18+' })]);
    prisma.work.count.mockResolvedValue(1);

    const result = await service.findWorks(EMPTY_QUERY);

    expect(result.items[0]?.is18plus).toBe(true);
  });

  describe('getTrending', () => {
    it('orders by weeklyLikeDelta desc, id asc tiebreak, take 3, assigns sequential rank', async () => {
      prisma.work.findMany.mockResolvedValue([
        WORK_ROW({ id: 'w1', weeklyLikeDelta: 620, priorWeekLikeDelta: 500 }),
        WORK_ROW({ id: 'w2', weeklyLikeDelta: 590, priorWeekLikeDelta: 500 }),
        WORK_ROW({ id: 'w3', weeklyLikeDelta: 560, priorWeekLikeDelta: 500 }),
      ]);

      const result = await service.getTrending();

      expect(prisma.work.findMany).toHaveBeenCalledWith({
        where: { ...PUBLIC_CONTENT, ...rightsAllowWhere('promotion') },
        orderBy: [{ weeklyLikeDelta: 'desc' }, { id: 'asc' }],
        take: 3,
      });
      expect(result).toHaveLength(3);
      expect(result[0]).toMatchObject({ id: 'w1', rank: 1, growthPct: 24 });
      expect(result[1]).toMatchObject({ id: 'w2', rank: 2, growthPct: 18 });
      expect(result[2]).toMatchObject({ id: 'w3', rank: 3, growthPct: 12 });
    });

    it('DR-10: is18plus true when audienceRating is 18+', async () => {
      prisma.work.findMany.mockResolvedValue([WORK_ROW({ audienceRating: '18+' })]);
      const result = await service.getTrending();
      expect(result[0]?.is18plus).toBe(true);
    });
  });

  describe('getActiveContest', () => {
    it('returns the most recent active contest, mapped to ActiveContest', async () => {
      prisma.contest.findMany.mockResolvedValue([
        {
          id: 'c1',
          category: 'CONCOURS',
          title: 'Prix du jeune mangaka 2026',
          subtitle: 'Doté par un éditeur · clôture 30 j',
          ctaLabel: 'Participer',
          href: '/concours',
          active: true,
          createdAt: new Date('2026-06-01'),
        },
      ]);

      const result = await service.getActiveContest();

      expect(prisma.contest.findMany).toHaveBeenCalledWith({
        where: { active: true, publishedAt: { not: null } },
        orderBy: { createdAt: 'desc' },
        take: 1,
      });
      expect(result).toEqual({
        id: 'c1',
        category: 'CONCOURS',
        title: 'Prix du jeune mangaka 2026',
        subtitle: 'Doté par un éditeur · clôture 30 j',
        ctaLabel: 'Participer',
        href: '/concours',
      });
    });

    it('returns null when no contest is active', async () => {
      prisma.contest.findMany.mockResolvedValue([]);

      const result = await service.getActiveContest();

      expect(result).toBeNull();
    });
  });

  describe('PE-1: editors set their own vitrine', () => {
    it('the rail is bounded, one entry per work, and skips an erased editor\'s picks', async () => {
      const row = (id: string, slug: string) => ({ id, editor: null, work: { id: `w-${slug}`, slug, title: slug, coverImage: null, genre: 'Seinen', audienceRating: 'Tous publics' } });
      prisma.editorPick.findMany.mockResolvedValue([row('p1', 'quai-nord'), row('p2', 'quai-nord'), row('p3', 'fil-de-sel')]);
      expect((await service.getEditorPicks()).map((p) => [p.id, p.workSlug])).toEqual([['p1', 'quai-nord'], ['p3', 'fil-de-sel']]);
      const q = prisma.editorPick.findMany.mock.calls[0][0];
      expect(q.take).toBeLessThanOrEqual(24);
      // A vitrine is a verified editor's (or an admin's, Task 22): a demoted, unverified or erased account's picks leave the rail.
      expect(q.where.OR).toEqual([{ editorId: null }, { editor: { deletedAt: null, OR: [{ role: 'editor', verified: true }, { role: 'admin' }] } }]);
    });
  });

  describe('CS-11: promotion is a clause the group grants', () => {
    it('a work whose group withdrew « Extraits pour la promotion » is neither a staff pick nor « En vogue »', async () => {
      await service.getEditorPicks();
      await service.getTrending();
      expect(prisma.editorPick.findMany.mock.calls[0][0].where.work).toMatchObject({ NOT: { rightsOptOuts: { has: 'promotion' } } });
      expect(prisma.work.findMany.mock.calls[0][0].where).toMatchObject({ NOT: { rightsOptOuts: { has: 'promotion' } } });
      // The catalog itself is publication, not promotion: an opted-out work stays listed.
      await service.findWorks(EMPTY_QUERY);
      expect(JSON.stringify(prisma.work.findMany.mock.calls[1][0].where)).not.toContain('rightsOptOuts');
    });
  });

  describe('getEditorPicks', () => {
    // Task 31: the rail draws the work (cover, title, genre) and who picked it, all from ONE query.
    it('orders by order asc and returns the work and who picked it: a house, a display name, or the platform', async () => {
      const work = (slug: string, over: Record<string, unknown> = {}) => ({ id: `w-${slug}`, slug, title: `T ${slug}`, coverImage: null, genre: 'Seinen', audienceRating: 'Tous publics', ...over });
      prisma.editorPick.findMany.mockResolvedValue([
        { id: 'ep1', editor: null, work: work('encre-blanche', { coverImage: 'https://cdn.test/eb.jpg', genre: 'Josei' }) },
        { id: 'ep2', editor: { displayName: 'Kana', publisherHouse: null, editorVerificationRequests: [{ houseName: 'Maison Tsubaki' }] }, work: work('quai-nord', { audienceRating: '18+' }) },
        { id: 'ep3', editor: { displayName: 'Admin Léa', publisherHouse: null, editorVerificationRequests: [] }, work: work('fil-de-sel') },
        // Task 35: the house's own name (renamed since the request) wins over the approved request's.
        { id: 'ep4', editor: { displayName: 'Rin', publisherHouse: { name: 'Éditions Kaze' }, editorVerificationRequests: [{ houseName: 'Maison Kaze' }] }, work: work('vent-sec') },
      ]);

      const result = await service.getEditorPicks();

      expect(prisma.editorPick.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.editorPick.findMany).toHaveBeenCalledWith({
        where: { work: { ...PUBLIC_CONTENT, ...rightsAllowWhere('promotion') }, OR: [{ editorId: null }, { editor: { deletedAt: null, OR: [{ role: 'editor', verified: true }, { role: 'admin' }] } }] },
        orderBy: [{ order: 'asc' }, { id: 'desc' }],
        take: 24,
        select: {
          id: true,
          work: { select: { id: true, slug: true, title: true, coverImage: true, genre: true, audienceRating: true } },
          editor: { select: { displayName: true, publisherHouse: { select: { name: true } }, editorVerificationRequests: { where: { status: 'approved' }, orderBy: { decidedAt: 'desc' }, take: 1, select: { houseName: true } } } },
        },
      });
      expect(result).toEqual([
        { id: 'ep1', workId: 'w-encre-blanche', workSlug: 'encre-blanche', title: 'T encre-blanche', cover: 'https://cdn.test/eb.jpg', genre: 'Josei', is18plus: false, pickedBy: 'Encre & Plume' },
        { id: 'ep2', workId: 'w-quai-nord', workSlug: 'quai-nord', title: 'T quai-nord', cover: null, genre: 'Seinen', is18plus: true, pickedBy: 'Maison Tsubaki' },
        { id: 'ep3', workId: 'w-fil-de-sel', workSlug: 'fil-de-sel', title: 'T fil-de-sel', cover: null, genre: 'Seinen', is18plus: false, pickedBy: 'Admin Léa' },
        { id: 'ep4', workId: 'w-vent-sec', workSlug: 'vent-sec', title: 'T vent-sec', cover: null, genre: 'Seinen', is18plus: false, pickedBy: 'Éditions Kaze' },
      ]);
    });
  });
});
