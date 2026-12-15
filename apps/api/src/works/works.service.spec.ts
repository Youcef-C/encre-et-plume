import { WORK_CHAPTER_PAGE_SIZE } from '@encre-et-plume/shared';
import { WorksService } from './works.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';

const WORK_ROW = (overrides: Partial<Record<string, unknown>> = {}) => ({
  id: 'w1',
  slug: 'lames-de-brume',
  title: 'Lames de Brume',
  coverImage: null,
  genre: 'Seinen',
  format: 'Manga',
  complete: true,
  audienceRating: 'Tous publics',
  publishedAt: new Date('2026-06-01'),
  synopsis: 'Une histoire de brume.',
  themes: ['Action'],
  hashtags: ['#seinen', '#brume'],
  proseExcerpt: null,
  likeCount: 3400,
  readCount: 128000,
  favoriteCount: 340,
  creators: [],
  fundingGoals: [],
  reviews: [],
  ...overrides,
});

const CREATOR_ROW = (overrides: Partial<Record<string, unknown>> = {}) => ({
  id: 'wc1',
  role: 'dessinateur',
  order: 0,
  account: {
    id: 'acc1',
    displayName: 'Yuki Moreau',
    profileSlug: 'dr1-yuki-moreau',
    avatar: null,
    profile: { city: 'Lyon' },
  },
  ...overrides,
});

const REVIEW_ROW = (overrides: Partial<Record<string, unknown>> = {}) => ({
  id: 'r1',
  authorName: 'Lea',
  storyRating: 4,
  artRating: 5,
  text: 'Superbe.',
  status: 'visible',
  createdAt: new Date('2026-06-10'),
  ...overrides,
});

describe('WorksService', () => {
  let service: WorksService;
  let prisma: {
    work: { findFirst: jest.Mock; update: jest.Mock };
    chapter: { findMany: jest.Mock; count: jest.Mock };
    planche: { findMany: jest.Mock; count: jest.Mock };
    subscription?: { count: jest.Mock; groupBy?: jest.Mock };
    review: { aggregate: jest.Mock };
    moderationAction: { findMany: jest.Mock };
  };
  let redis: { get: jest.Mock; set: jest.Mock };

  beforeEach(() => {
    prisma = {
      work: { findFirst: jest.fn().mockResolvedValue(null), update: jest.fn() },
      chapter: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      planche: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      review: { aggregate: jest.fn().mockResolvedValue({ _avg: { storyRating: null, artRating: null }, _count: { _all: 0 } }) },
      moderationAction: { findMany: jest.fn().mockResolvedValue([]) },
    };
    redis = { get: jest.fn().mockResolvedValue(null), set: jest.fn().mockResolvedValue(undefined) };
    service = new WorksService(prisma as unknown as PrismaService, redis as unknown as RedisService);
  });

  describe('getWork', () => {
    it('returns null for an unpublished/missing slug', async () => {
      prisma.work.findFirst.mockResolvedValue(null);

      const result = await service.getWork('inconnu');

      expect(result).toBeNull();
      // AD-4: the page read keeps revoked works (their creators and the staff still open it); the controller gates.
      expect(prisma.work.findFirst.mock.calls[0][0].where).toEqual({ slug: 'inconnu', publishedAt: { not: null } });
    });

    it('AD-4: a visible work carries no notice; a revoked one carries its latest revoke from the history', async () => {
      prisma.work.findFirst.mockResolvedValue(WORK_ROW());
      expect((await service.getWork('lames-de-brume'))?.moderation).toBeNull();
      expect(prisma.moderationAction.findMany).not.toHaveBeenCalled();

      const at = new Date('2026-12-10T10:00:00Z');
      prisma.work.findFirst.mockResolvedValue(WORK_ROW({ moderationStatus: 'hidden' }));
      prisma.moderationAction.findMany.mockResolvedValue([{ targetId: WORK_ROW().id, note: 'Plagiat', createdAt: at }]);
      expect((await service.getWork('lames-de-brume'))?.moderation).toEqual({ motif: 'Plagiat', at: at.toISOString() });
    });

    it('AD-4: hidden without any revoke row is still hidden (the stored status decides, never the audit)', async () => {
      prisma.work.findFirst.mockResolvedValue(WORK_ROW({ moderationStatus: 'hidden' }));
      prisma.moderationAction.findMany.mockResolvedValue([]);
      expect((await service.getWork('lames-de-brume'))?.moderation).toEqual({ motif: null, at: null });
    });

    it('AD-4: the chapter and planche lists of a revoked work are public reads (PUBLIC_CONTENT)', async () => {
      await service.getChapters('lames-de-brume', 1);
      await service.getPlanches('lames-de-brume');
      expect(prisma.work.findFirst.mock.calls[0][0].where).toEqual({ slug: 'lames-de-brume', ...PUBLIC_CONTENT });
      expect(prisma.work.findFirst.mock.calls[1][0].where).toEqual({ slug: 'lames-de-brume', ...PUBLIC_CONTENT });
    });

    it('maps a published work: stats, synopsis, hashtags, no team/funding/reviews', async () => {
      prisma.work.findFirst.mockResolvedValue(WORK_ROW());
      prisma.chapter.count.mockResolvedValue(12);

      const result = await service.getWork('lames-de-brume');

      expect(result).toMatchObject({
        id: 'w1',
        slug: 'lames-de-brume',
        title: 'Lames de Brume',
        cover: null,
        genre: 'Seinen',
        format: 'Manga',
        complete: true,
        audienceRating: 'Tous publics',
        meta: '12 ch.', // derived: no WorkCreator rows on this fixture
        synopsis: 'Une histoire de brume.',
        themes: ['Action'],
        hashtags: ['#seinen', '#brume'],
        proseExcerpt: null,
        likeCount: 3400,
        readCount: 128000,
        favoriteCount: 340,
        chapterCount: 12,
        team: [],
        fundingGoals: [],
        reviews: [],
      });
    });

    it('F-22: returns themes (F-20 fr labels) and keeps hashtags (mature derivation input)', async () => {
      prisma.work.findFirst.mockResolvedValue(WORK_ROW({ themes: ['Action', 'Aventure'], hashtags: ['#seinen'] }));

      const result = await service.getWork('lames-de-brume');

      expect(result?.themes).toEqual(['Action', 'Aventure']);
      expect(result?.hashtags).toEqual(['#seinen']);
    });

    it('MC-3 Mode B: collabOpen follows the live project\'s « Demandes de collaboration » toggle', async () => {
      const open = { collabOpen: true, deletedAt: null, archivedAt: null };
      for (const [project, expected] of [
        [open, true],
        [{ ...open, collabOpen: false }, false],
        [{ ...open, deletedAt: new Date() }, false],
        [{ ...open, archivedAt: new Date() }, false],
        [null, false],
      ] as const) {
        prisma.work.findFirst.mockResolvedValue(WORK_ROW({ project }));
        expect((await service.getWork('lames-de-brume'))?.collabOpen).toBe(expected);
      }
    });

    it('maps team from WorkCreator rows (name/slug/role/city/avatar)', async () => {
      prisma.work.findFirst.mockResolvedValue(WORK_ROW({ creators: [CREATOR_ROW()] }));

      const result = await service.getWork('lames-de-brume');

      expect(result?.team).toEqual([
        { id: 'acc1', name: 'Yuki Moreau', slug: 'dr1-yuki-moreau', role: 'dessinateur', city: 'Lyon', avatar: null },
      ]);
    });

    it('CS-11: a former co-author stays credited, marked and listed after the current team (droit de paternité)', async () => {
      prisma.work.findFirst.mockResolvedValue(
        WORK_ROW({
          creators: [
            CREATOR_ROW({ order: 0, retiredAt: new Date(), account: { id: 'old', displayName: 'Léa Martin', profileSlug: 'l', avatar: null, profile: null } }),
            CREATOR_ROW({ order: 1 }),
          ],
        }),
      );
      const result = await service.getWork('lames-de-brume');
      expect(result?.team.map((m) => [m.id, m.former ?? false])).toEqual([['acc1', false], ['old', true]]);
    });

    it('derives meta from the real creators and the real published-chapter count', async () => {
      prisma.work.findFirst.mockResolvedValue(
        WORK_ROW({
          creators: [
            CREATOR_ROW({ order: 0, role: 'scenariste', account: { id: 'a1', displayName: 'Camille Roux', profileSlug: 'c', avatar: null, profile: null } }),
            CREATOR_ROW({ order: 1, account: { id: 'a2', displayName: 'Yuki Moreau', profileSlug: 'y', avatar: null, profile: null } }),
          ],
        }),
      );
      prisma.chapter.count.mockResolvedValue(12);

      const result = await service.getWork('lames-de-brume');

      expect(result?.meta).toBe('Camille Roux × Yuki Moreau, 12 ch.');
    });

    it('city is null when the account has no profile', async () => {
      prisma.work.findFirst.mockResolvedValue(
        WORK_ROW({ creators: [CREATOR_ROW({ account: { id: 'acc2', displayName: 'X', profileSlug: 'x', avatar: null, profile: null } })] }),
      );

      const result = await service.getWork('lames-de-brume');

      expect(result?.team[0].city).toBeNull();
    });

    it('funding goal pct = round(current/target*100), clamped to 100, guarded against target<=0', async () => {
      prisma.work.findFirst.mockResolvedValue(
        WORK_ROW({
          fundingGoals: [
            { id: 'fg1', title: 'Impression', description: 'Papier', targetCents: 10000, order: 0 },
            { id: 'fg2', title: 'Surprogress', description: '', targetCents: 2500, order: 1 },
            { id: 'fg3', title: 'Zero target', description: '', targetCents: 0, order: 2 },
          ],
        }),
      );
      // MR-2: current = 2 active subscribers on a 25 € tier, from the subscriptions, not a stored figure.
      prisma.subscription = { count: jest.fn(), groupBy: jest.fn().mockResolvedValue([{ tierId: "t1", _count: { _all: 2 } }]) };
      (prisma as never as { supportTier: unknown }).supportTier = { findMany: jest.fn().mockResolvedValue([{ id: 't1', priceCents: 2500 }]) };

      const result = await service.getWork('lames-de-brume');

      expect(result?.fundingGoals).toEqual([
        { id: 'fg1', title: 'Impression', description: 'Papier', currentCents: 5000, targetCents: 10000, pct: 50 },
        { id: 'fg2', title: 'Surprogress', description: '', currentCents: 5000, targetCents: 2500, pct: 100 },
        { id: 'fg3', title: 'Zero target', description: '', currentCents: 5000, targetCents: 0, pct: 0 },
      ]);
    });

    it('proseExcerpt is returned only when format === Roman', async () => {
      prisma.work.findFirst.mockResolvedValue(WORK_ROW({ format: 'Manga', proseExcerpt: 'stored but hidden' }));
      const manga = await service.getWork('lames-de-brume');
      expect(manga?.proseExcerpt).toBeNull();

      prisma.work.findFirst.mockResolvedValue(WORK_ROW({ format: 'Roman', proseExcerpt: 'La pluie...' }));
      const roman = await service.getWork('le-murmure');
      expect(roman?.proseExcerpt).toBe('La pluie...');
    });

    it('aggregates ratingAvg/ratingStoryAvg/ratingArtAvg/reviewCount from the visible reviews only (overall = mean of both dimensions)', async () => {
      prisma.work.findFirst.mockResolvedValue(WORK_ROW());
      prisma.review.aggregate.mockResolvedValue({ _avg: { storyRating: 4.5, artRating: 3.5 }, _count: { _all: 2 } });

      const result = await service.getWork('lames-de-brume');

      expect(prisma.review.aggregate.mock.calls[0][0].where).toMatchObject({ workId: 'w1', status: 'visible' });
      expect(result?.ratingAvg).toBe(4);
      expect(result?.ratingStoryAvg).toBe(4.5);
      expect(result?.ratingArtAvg).toBe(3.5);
      expect(result?.reviewCount).toBe(2);
    });

    it('rating fields are all 0 when there are no reviews', async () => {
      prisma.work.findFirst.mockResolvedValue(WORK_ROW({ reviews: [] }));

      const result = await service.getWork('lames-de-brume');

      expect(result?.ratingAvg).toBe(0);
      expect(result?.ratingStoryAvg).toBe(0);
      expect(result?.ratingArtAvg).toBe(0);
      expect(result?.reviewCount).toBe(0);
    });

    it('a hidden review is still returned with hidden:true and text blanked', async () => {
      prisma.work.findFirst.mockResolvedValue(WORK_ROW({ reviews: [REVIEW_ROW({ status: 'hidden', text: 'contenu modéré' })] }));

      const result = await service.getWork('lames-de-brume');

      expect(result?.reviews).toEqual([
        { id: 'r1', authorName: 'Lea', storyRating: 4, artRating: 5, text: '', hidden: true },
      ]);
    });

    it('serves only the first page of non-deleted reviews from non-erased authors', async () => {
      prisma.work.findFirst.mockResolvedValue(WORK_ROW());
      await service.getWork('lames-de-brume');
      const reviews = prisma.work.findFirst.mock.calls[0][0].include.reviews;
      expect(reviews.where.status).toEqual({ in: ['visible', 'hidden'] });
      expect(reviews.where.OR).toEqual([{ authorId: null }, { author: { deletedAt: null } }]);
      expect(reviews.take).toBe(10);
    });

    it('chapterCount counts published chapters only (publishAt <= now)', async () => {
      prisma.work.findFirst.mockResolvedValue(WORK_ROW());
      prisma.chapter.count.mockResolvedValue(7);

      const result = await service.getWork('lames-de-brume');

      expect(prisma.chapter.count).toHaveBeenCalledWith({
        where: { workId: 'w1', status: 'published', publishAt: { lte: expect.any(Date) } },
      });
      expect(result?.chapterCount).toBe(7);
    });

    it('performs no write (AC-B7 — pure read)', async () => {
      prisma.work.findFirst.mockResolvedValue(WORK_ROW());

      await service.getWork('lames-de-brume');

      expect(prisma.work.update).not.toHaveBeenCalled();
    });

    it('DR-12: an Illustration(s) work maps ordered collectionItems', async () => {
      prisma.work.findFirst.mockResolvedValue(
        WORK_ROW({
          format: 'Illustration(s)',
          collectionItems: [
            { order: 0, illustration: { id: 'a', title: 'A', image: null, likeCount: 5, category: 'personnages', genres: [] } },
            { order: 1, illustration: { id: 'b', title: 'B', image: 'x', likeCount: 9, category: 'decors', genres: [] } },
          ],
        }),
      );

      const result = await service.getWork('carnet-d-encre');

      expect(result?.collectionItems?.map((i) => i.id)).toEqual(['a', 'b']);
      expect(result?.collectionItems?.[1]).toMatchObject({ id: 'b', thumbnail: 'x', categoryLabel: 'Décors', order: 1 });
    });

    it('BE-9: excludes unpublished (private) members from the public collectionItems query', async () => {
      prisma.work.findFirst.mockResolvedValue(WORK_ROW({ format: 'Illustration(s)', collectionItems: [] }));

      await service.getWork('carnet-d-encre');

      const include = prisma.work.findFirst.mock.calls[0][0].include;
      expect(include.collectionItems.where).toEqual({ illustration: { ...PUBLIC_CONTENT } });
    });

    it('DR-12: a non-collection (Manga) work has collectionItems null', async () => {
      prisma.work.findFirst.mockResolvedValue(WORK_ROW({ format: 'Manga' }));

      const result = await service.getWork('lames-de-brume');

      expect(result?.collectionItems).toBeNull();
    });
  });

  describe('getChapters', () => {
    it('returns null when the work is missing/unpublished', async () => {
      prisma.work.findFirst.mockResolvedValue(null);

      const result = await service.getChapters('inconnu', 1);

      expect(result).toBeNull();
    });

    it('paginates published chapters only, ordered by number asc', async () => {
      prisma.work.findFirst.mockResolvedValue({ id: 'w1' });
      prisma.chapter.count.mockResolvedValue(25);
      prisma.chapter.findMany.mockResolvedValue([
        { id: 'c1', number: 1, title: 'Sous la pluie', _count: { pages: 22 }, publishAt: new Date('2026-01-01'), likeCount: 1800, premium: false },
      ]);

      const result = await service.getChapters('lames-de-brume', 2);

      const findManyArgs = prisma.chapter.findMany.mock.calls[0][0];
      expect(findManyArgs.where).toEqual({ workId: 'w1', status: 'published', publishAt: { lte: expect.any(Date) } });
      expect(findManyArgs.orderBy).toEqual({ number: 'asc' });
      expect(findManyArgs.skip).toBe((2 - 1) * WORK_CHAPTER_PAGE_SIZE);
      expect(findManyArgs.take).toBe(WORK_CHAPTER_PAGE_SIZE);

      expect(prisma.chapter.count.mock.calls[0][0].where).toEqual(findManyArgs.where);

      expect(result).toEqual({
        items: [
          {
            id: 'c1',
            number: 1,
            title: 'Sous la pluie',
            plancheCount: 22,
            publishedAt: '2026-01-01T00:00:00.000Z',
            likeCount: 1800,
            locked: false,
            lockReason: null,
          },
        ],
        total: 25,
        page: 2,
        pageSize: WORK_CHAPTER_PAGE_SIZE,
        totalPages: Math.ceil(25 / WORK_CHAPTER_PAGE_SIZE),
      });
    });

    it('marks a premium chapter locked with reason "premium" (DR-4)', async () => {
      prisma.work.findFirst.mockResolvedValue({ id: 'w1' });
      prisma.chapter.count.mockResolvedValue(1);
      prisma.chapter.findMany.mockResolvedValue([
        { id: 'c4', number: 4, title: null, _count: { pages: 19 }, publishAt: new Date('2024-11-01'), likeCount: 820, premium: true },
      ]);

      const result = await service.getChapters('lames-de-brume', 1);

      expect(result?.items[0]).toMatchObject({ locked: true, lockReason: 'premium' });
    });

    it('non-premium chapter is not locked (lockReason null)', async () => {
      prisma.work.findFirst.mockResolvedValue({ id: 'w1' });
      prisma.chapter.count.mockResolvedValue(1);
      prisma.chapter.findMany.mockResolvedValue([
        { id: 'c1', number: 1, title: 'Sous la pluie', _count: { pages: 22 }, publishAt: new Date('2024-03-14'), likeCount: 1800, premium: false },
      ]);

      const result = await service.getChapters('lames-de-brume', 1);

      expect(result?.items[0]).toMatchObject({ locked: false, lockReason: null });
    });

    // DB pass 2026-08-02 — `Chapter.plancheCount` was a stored counter with NO writer anywhere in
    // apps/api: it kept whatever the seed put there while planches were added/removed underneath.
    // It is now DERIVED from the chapter's reader planches (`Planche` with `chapterId` set), which
    // is exactly what this list means by "N planches", and the column is gone.
    it('derives plancheCount from the chapter reader planches, in the SAME query (no N+1)', async () => {
      prisma.work.findFirst.mockResolvedValue({ id: 'w1' });
      prisma.chapter.count.mockResolvedValue(2);
      prisma.chapter.findMany.mockResolvedValue([
        { id: 'c1', number: 1, title: 'Sous la pluie', _count: { pages: 6 }, publishAt: new Date('2024-03-14'), likeCount: 1800, premium: false },
        { id: 'c2', number: 2, title: null, _count: { pages: 0 }, publishAt: new Date('2024-06-21'), likeCount: 900, premium: false },
      ]);

      const result = await service.getChapters('lames-de-brume', 1);

      expect(result?.items.map((i) => i.plancheCount)).toEqual([6, 0]);
      // The count rides along on the page query — one query for N chapters, not one per chapter.
      expect(prisma.chapter.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.chapter.findMany.mock.calls[0][0].include).toEqual({ _count: { select: { pages: true } } });
      expect(prisma.planche.count).not.toHaveBeenCalled();
      expect(prisma.planche.findMany).not.toHaveBeenCalled();
    });
  });

  describe('getPlanches', () => {
    it('returns null when the work is missing/unpublished', async () => {
      prisma.work.findFirst.mockResolvedValue(null);

      const result = await service.getPlanches('inconnu');

      expect(result).toBeNull();
    });

    it('returns planches ordered by order asc', async () => {
      prisma.work.findFirst.mockResolvedValue({ id: 'w1' });
      prisma.planche.findMany.mockResolvedValue([{ id: 'p1', image: 'img.jpg', caption: 'Planche 1' }]);

      const result = await service.getPlanches('lames-de-brume');

      expect(prisma.planche.findMany).toHaveBeenCalledWith({ where: { workId: 'w1', chapterId: null }, orderBy: { order: 'asc' } });
      expect(result).toEqual([{ id: 'p1', image: 'img.jpg', caption: 'Planche 1' }]);
    });

    it('excludes DR-4 reader pages (chapterId set) from the work-level grid (DR-4 regression)', async () => {
      prisma.work.findFirst.mockResolvedValue({ id: 'w1' });
      prisma.planche.findMany.mockResolvedValue([]);

      await service.getPlanches('lames-de-brume');

      expect(prisma.planche.findMany.mock.calls[0][0].where).toEqual({ workId: 'w1', chapterId: null });
    });

    it('an empty array is a valid response', async () => {
      prisma.work.findFirst.mockResolvedValue({ id: 'w1' });
      prisma.planche.findMany.mockResolvedValue([]);

      const result = await service.getPlanches('lames-de-brume');

      expect(result).toEqual([]);
    });
  });

  describe('getAudienceRating (H2)', () => {
    it('returns null when the work is missing/unpublished', async () => {
      prisma.work.findFirst.mockResolvedValue(null);

      const result = await service.getAudienceRating('inconnu');

      expect(result).toBeNull();
    });

    it("returns the work's audienceRating when found", async () => {
      prisma.work.findFirst.mockResolvedValue({ audienceRating: '18+' });

      const result = await service.getAudienceRating('le-dernier-ronin');

      expect(prisma.work.findFirst.mock.calls[0][0]).toEqual({
        where: { slug: 'le-dernier-ronin', ...PUBLIC_CONTENT },
        select: { audienceRating: true },
      });
      expect(result).toBe('18+');
    });
  });

  describe('isSupporter (MR-1)', () => {
    it('true only for an ACTIVE project-scope subscription on this work', async () => {
      prisma.subscription = { count: jest.fn().mockResolvedValue(1) };
      prisma.work.findFirst.mockResolvedValue({ id: 'w1' });

      await expect(service.isSupporter('acc-fan', 'lames-de-brume')).resolves.toBe(true);
      expect(prisma.subscription.count).toHaveBeenCalledWith({
        where: { supporterId: 'acc-fan', scope: 'project', scopeId: 'w1', OR: [{ status: { in: ['active', 'past_due', 'cancelled'] }, currentPeriodEnd: { gt: expect.any(Date) } }, { status: 'active', currentPeriodEnd: { gt: expect.any(Date) } }] },
      });

      prisma.subscription.count.mockResolvedValue(0);
      await expect(service.isSupporter('acc-x', 'lames-de-brume')).resolves.toBe(false);

      prisma.work.findFirst.mockResolvedValue(null);
      await expect(service.isSupporter('acc-fan', 'inconnu')).resolves.toBe(false);
      expect(prisma.work.findFirst.mock.calls.at(-1)[0].where).toEqual({ slug: 'inconnu', ...PUBLIC_CONTENT }); // AD-4
    });
  });
});
