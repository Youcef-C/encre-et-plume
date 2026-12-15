import { RankingService } from './ranking.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { RANKING_LIMIT, RANKING_ORDER_BY } from './ranking.util';
import { WORK_META_INCLUDE } from '../works/work-meta';
import { PUBLIC_CONTENT } from '../moderation/visibility';

const ILLUSTRATION = (overrides: Partial<Record<string, unknown>> = {}) => ({
  id: 'illus-1',
  title: 'Pluie de Néons',
  artistName: 'Yuki Moreau',
  category: 'couvertures',
  genres: ['Shōnen'],
  likeCount: 12401,
  image: 'https://cdn/illus.jpg',
  ...overrides,
});

const PROFILE = (overrides: Partial<Record<string, unknown>> = {}) => ({
  id: 'profile-1',
  trendingScore: 100,
  creatorRoles: ['dessinateur'],
  account: { id: 'acc-1', displayName: 'Yuki Moreau', profileSlug: 'dr1-yuki-moreau', avatar: null },
  ...overrides,
});

const WORK = (overrides: Partial<Record<string, unknown>> = {}) => ({
  id: 'work-1',
  slug: 'neon-sutra',
  title: 'Néon Sutra',
  coverImage: null,
  genre: 'Shōnen',
  format: 'Manga',
  chapterCount: 24,
  creators: [{ account: { displayName: 'Léa Bernard' } }, { account: { displayName: 'Hugo Duval' } }],
  likeCount: 8100,
  ...overrides,
});

describe('RankingService', () => {
  let service: RankingService;
  let prisma: { work: { findMany: jest.Mock }; illustration: { findMany: jest.Mock }; profile: { findMany: jest.Mock } };
  let redis: { get: jest.Mock; set: jest.Mock };

  beforeEach(() => {
    prisma = { work: { findMany: jest.fn() }, illustration: { findMany: jest.fn() }, profile: { findMany: jest.fn() } };
    // Cache miss on every read so tests exercise the Prisma path deterministically (mirrors HomeService tests).
    redis = { get: jest.fn().mockResolvedValue(null), set: jest.fn().mockResolvedValue(undefined) };
    service = new RankingService(prisma as unknown as PrismaService, redis as unknown as RedisService);
  });

  it('orders by likeCount desc with id asc tiebreak, and passes take: limit', async () => {
    prisma.work.findMany.mockResolvedValue([WORK({ id: 'w1' }), WORK({ id: 'w2' })]);

    await service.getAllTime(undefined, RANKING_LIMIT);

    expect(prisma.work.findMany).toHaveBeenCalledWith({
      where: { ...PUBLIC_CONTENT },
      orderBy: RANKING_ORDER_BY,
      take: RANKING_LIMIT,
      include: WORK_META_INCLUDE,
    });
  });

  it('with no genre, queries with an empty where clause', async () => {
    prisma.work.findMany.mockResolvedValue([]);

    await service.getAllTime(undefined, RANKING_LIMIT);

    expect(prisma.work.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { ...PUBLIC_CONTENT } }));
  });

  it('with genre "Seinen", queries with a genre-equality where clause', async () => {
    prisma.work.findMany.mockResolvedValue([]);

    await service.getAllTime('Seinen', RANKING_LIMIT);

    expect(prisma.work.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { ...PUBLIC_CONTENT, genre: 'Seinen' } }));
  });

  it('returns an empty array for an unknown genre with no matches', async () => {
    prisma.work.findMany.mockResolvedValue([]);

    const result = await service.getAllTime('Inconnu', RANKING_LIMIT);

    expect(result).toEqual([]);
  });

  it('maps works to 1-based ranked rows, passing through cover: null', async () => {
    prisma.work.findMany.mockResolvedValue([WORK({ id: 'w1' }), WORK({ id: 'w2', slug: 'lames-de-brume', title: 'Lames de Brume' })]);

    const result = await service.getAllTime(undefined, RANKING_LIMIT);

    expect(result).toEqual([
      { id: 'w1', slug: 'neon-sutra', rank: 1, title: 'Néon Sutra', cover: null, meta: 'Léa Bernard × Hugo Duval, 24 ch.', is18plus: false },
      { id: 'w2', slug: 'lames-de-brume', rank: 2, title: 'Lames de Brume', cover: null, meta: 'Léa Bernard × Hugo Duval, 24 ch.', is18plus: false },
    ]);
  });

  describe('caching (fail-open Redis, 60s TTL, keyed per genre)', () => {
    it('caches under "ranking:all-time:all" when no genre is given', async () => {
      prisma.work.findMany.mockResolvedValue([WORK({ id: 'w1' })]);

      await service.getAllTime(undefined, RANKING_LIMIT);

      expect(redis.get).toHaveBeenCalledWith('ranking:all-time:all');
      expect(redis.set).toHaveBeenCalledWith('ranking:all-time:all', expect.any(String), 'EX', 60);
    });

    it('caches under a genre-specific key when a genre is given', async () => {
      prisma.work.findMany.mockResolvedValue([]);

      await service.getAllTime('Seinen', RANKING_LIMIT);

      expect(redis.get).toHaveBeenCalledWith('ranking:all-time:Seinen');
    });

    it('returns the cached value and skips Prisma on a cache hit', async () => {
      const cached = [{ id: 'w1', slug: 'neon-sutra', rank: 1, title: 'Néon Sutra', cover: null, meta: 'meta' }];
      redis.get.mockResolvedValue(JSON.stringify(cached));

      const result = await service.getAllTime(undefined, RANKING_LIMIT);

      expect(result).toEqual(cached);
      expect(prisma.work.findMany).not.toHaveBeenCalled();
    });

    it('normalizes a whitespace-padded genre to the SAME cache key and the SAME where-filter as the trimmed genre', async () => {
      prisma.work.findMany.mockResolvedValue([]);

      await service.getAllTime('Seinen ', RANKING_LIMIT);

      // Same canonical key as the trimmed genre — must not poison `ranking:all-time:Seinen`
      // with a whitespace-caused empty result.
      expect(redis.get).toHaveBeenCalledWith('ranking:all-time:Seinen');
      expect(redis.set).toHaveBeenCalledWith('ranking:all-time:Seinen', expect.any(String), 'EX', 60);
      // Same where-filter as the trimmed genre — must not query with the raw trailing space.
      expect(prisma.work.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { ...PUBLIC_CONTENT, genre: 'Seinen' } }));
    });

    it('treats a whitespace-only genre as no filter (empty-after-trim = "Tout")', async () => {
      prisma.work.findMany.mockResolvedValue([]);

      await service.getAllTime('   ', RANKING_LIMIT);

      expect(redis.get).toHaveBeenCalledWith('ranking:all-time:all');
      expect(prisma.work.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { ...PUBLIC_CONTENT } }));
    });
  });

  describe('getByCategory (DR-7 Classement category tabs)', () => {
    it('mangas: queries Work with format Manga, the shared ranking order, and maps to RankingEntry', async () => {
      prisma.work.findMany.mockResolvedValue([WORK({ id: 'w1' })]);

      const result = await service.getByCategory('mangas', RANKING_LIMIT);

      expect(prisma.work.findMany).toHaveBeenCalledWith({ where: { format: 'Manga', ...PUBLIC_CONTENT }, orderBy: RANKING_ORDER_BY, take: RANKING_LIMIT, include: WORK_META_INCLUDE });
      expect(result).toEqual([{ rank: 1, id: 'w1', title: 'Néon Sutra', meta: 'Léa Bernard × Hugo Duval, 24 ch.', cover: null, href: '/oeuvre/neon-sutra', is18plus: false }]);
    });

    it('romans: queries Work with format Roman', async () => {
      prisma.work.findMany.mockResolvedValue([]);

      await service.getByCategory('romans', RANKING_LIMIT);

      expect(prisma.work.findMany).toHaveBeenCalledWith({ where: { format: 'Roman', ...PUBLIC_CONTENT }, orderBy: RANKING_ORDER_BY, take: RANKING_LIMIT, include: WORK_META_INCLUDE });
    });

    it('illustrations: queries published Illustration ordered by likeCount desc, id asc, and maps to RankingEntry', async () => {
      prisma.illustration.findMany.mockResolvedValue([ILLUSTRATION()]);

      const result = await service.getByCategory('illustrations', RANKING_LIMIT);

      expect(prisma.illustration.findMany).toHaveBeenCalledWith({
        where: { ...PUBLIC_CONTENT },
        orderBy: [{ likeCount: 'desc' }, { id: 'asc' }],
        take: RANKING_LIMIT,
      });
      expect(result).toEqual([{ rank: 1, id: 'illus-1', title: 'Pluie de Néons', meta: 'Yuki Moreau, Couvertures, 12401 ♥', cover: 'https://cdn/illus.jpg', href: '/illustration/illus-1', is18plus: false }]);
    });

    it('createurs: queries Profile with a creator role, ordered by trendingScore desc, id asc, and maps to RankingEntry', async () => {
      prisma.profile.findMany.mockResolvedValue([PROFILE()]);

      const result = await service.getByCategory('createurs', RANKING_LIMIT);

      expect(prisma.profile.findMany).toHaveBeenCalledWith({
        where: { creatorRoles: { hasSome: ['scenariste', 'dessinateur'] }, trendingScore: { gt: 0 } },
        orderBy: [{ trendingScore: 'desc' }, { id: 'asc' }],
        take: RANKING_LIMIT,
        include: { account: true },
      });
      expect(result).toEqual([{ rank: 1, id: 'acc-1', title: 'Yuki Moreau', meta: 'Dessin', cover: null, href: '/dr1-yuki-moreau', is18plus: false }]);
    });

    it('createurs: excludes zero-trendingScore profiles via the where-filter (real DB won\'t return them)', async () => {
      prisma.profile.findMany.mockResolvedValue([]);

      const result = await service.getByCategory('createurs', RANKING_LIMIT);

      expect(prisma.profile.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { creatorRoles: { hasSome: ['scenariste', 'dessinateur'] }, trendingScore: { gt: 0 } } }));
      expect(result).toEqual([]);
    });

    it('returns an empty array for an unknown category, without querying Prisma', async () => {
      const result = await service.getByCategory('inconnu', RANKING_LIMIT);

      expect(result).toEqual([]);
      expect(prisma.work.findMany).not.toHaveBeenCalled();
      expect(prisma.illustration.findMany).not.toHaveBeenCalled();
      expect(prisma.profile.findMany).not.toHaveBeenCalled();
    });

    describe('caching (fail-open Redis, 60s TTL, keyed per category)', () => {
      it('caches under "ranking:cat:<category>"', async () => {
        prisma.work.findMany.mockResolvedValue([]);

        await service.getByCategory('mangas', RANKING_LIMIT);

        expect(redis.get).toHaveBeenCalledWith('ranking:cat:mangas');
        expect(redis.set).toHaveBeenCalledWith('ranking:cat:mangas', expect.any(String), 'EX', 60);
      });

      it('returns the cached value and skips Prisma on a cache hit', async () => {
        const cached = [{ rank: 1, id: 'w1', title: 'Néon Sutra', meta: 'meta', cover: null, href: '/oeuvre/neon-sutra', is18plus: false }];
        redis.get.mockResolvedValue(JSON.stringify(cached));

        const result = await service.getByCategory('mangas', RANKING_LIMIT);

        expect(result).toEqual(cached);
        expect(prisma.work.findMany).not.toHaveBeenCalled();
      });
    });
  });
});
