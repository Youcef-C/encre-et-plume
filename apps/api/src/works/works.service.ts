import { Injectable } from '@nestjs/common';
import type { CollectionItemDto, ContentModeration, PlancheDto, WorkChaptersResponse, WorkCreatorDto, WorkDetail, WorkReviewDto } from '@encre-et-plume/shared';
import { REVIEWS_PAGE_SIZE, WORK_CHAPTER_PAGE_SIZE, WORK_FORMAT_ILLUSTRATIONS, galleryCategoryLabel, hasPlus18Genre } from '@encre-et-plume/shared';
import { COUNTED_REVIEWS, ratingAvg as ratingOf } from '../projects/work-stats';
import { PrismaService } from '../prisma/prisma.service';
import { workMeta } from './work-meta';
import { RedisService } from '../redis/redis.service';
import { PUBLIC_CONTENT, mayViewHidden, revokeNotices } from '../moderation/visibility';
import { currentMonthlyCents, goalDto } from '../payments/goals';
import { mayReadPremium } from '../reader/chapter-access';

const CACHE_TTL_S = 60; // ponytail: 60s TTL, mirrors HomeService/CatalogService's cached().

/**
 * DR-3 work page "Œuvre". Public, read-only, cached in Redis (fail-open — a cache miss or Redis
 * outage falls through to Postgres, never errors the request). Extends the DR-1/DR-2 Work/Chapter
 * models; never writes (no read-count/like side effects here — AC-B7, DR-4/DR-9 own those).
 */
@Injectable()
export class WorksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async getWork(slug: string): Promise<WorkDetail | null> {
    return this.cached(`work:${slug}`, async () => {
      // AD-4: not PUBLIC_CONTENT on purpose: a revoked work keeps reaching its creators and the staff (with the
      // notice); the controller answers the public 404 through mayViewHidden. The payload is viewer-agnostic.
      // `moderation` is set iff the STORED status is hidden (revokeNotices gives every hidden id a notice).
      const work = await this.prisma.work.findFirst({
        where: { slug, publishedAt: { not: null } },
        include: {
          creators: { orderBy: { order: 'asc' }, include: { account: { include: { profile: true } } } },
          fundingGoals: { orderBy: { order: 'asc' } },
          // PUB-3: first page only (ReviewsService pages the rest); a deleted review or an erased author is never served.
          reviews: {
            where: { status: { in: ['visible', 'hidden'] }, OR: [{ authorId: null }, { author: { deletedAt: null } }] },
            orderBy: { id: 'desc' },
            take: REVIEWS_PAGE_SIZE,
          },
          // DR-12: ordered member illustrations — mapped only for Illustration(s) (collection) works.
          // BE-9: the œuvre page is public — exclude private (unpublished) members.
          collectionItems: {
            where: { illustration: PUBLIC_CONTENT },
            orderBy: { order: 'asc' },
            include: { illustration: true },
          },
          // DR-12: a collection work's meta line counts its MEMBERS, not chapters — and it counts
          // every member, not just the publicly visible ones the grid above filters to.
          _count: { select: { collectionItems: true } },
          project: { select: { collabOpen: true, deletedAt: true, archivedAt: true } }, // MC-3 Mode B
        },
      });
      if (!work) return null;

      const chapterCount = await this.prisma.chapter.count({
        where: { workId: work.id, status: 'published', publishAt: { lte: new Date() } },
      });

      const stats = await this.prisma.review.aggregate({
        where: { workId: work.id, ...COUNTED_REVIEWS },
        _avg: { storyRating: true, artRating: true },
        _count: { _all: true },
      });
      const moderation = work.moderationStatus === 'hidden' ? ((await revokeNotices(this.prisma, 'work', [work.id])).get(work.id) ?? null) : null;
      // MR-2: the goals' progress is the project's live monthly support, not a stored figure.
      const monthly = work.fundingGoals.length ? await currentMonthlyCents(this.prisma, 'project', work.id) : 0;
      return mapWorkDetail(work, chapterCount, stats, monthly, moderation);
    });
  }

  async getChapters(slug: string, page: number): Promise<WorkChaptersResponse | null> {
    return this.cached(`work:${slug}:chapters:${page}`, async () => {
      const work = await this.prisma.work.findFirst({ where: { slug, ...PUBLIC_CONTENT } });
      if (!work) return null;

      const where = { workId: work.id, status: 'published' as const, publishAt: { lte: new Date() } };
      const skip = (page - 1) * WORK_CHAPTER_PAGE_SIZE;

      const [rows, total] = await Promise.all([
        this.prisma.chapter.findMany({
          where,
          orderBy: { number: 'asc' },
          skip,
          take: WORK_CHAPTER_PAGE_SIZE,
          // DB pass 2026-08-02 — `plancheCount` is DERIVED here, never stored. `_count` rides along on
          // this one query, so N chapters still cost one round trip (no N+1).
          include: { _count: { select: { pages: true } } },
        }),
        this.prisma.chapter.count({ where }),
      ]);

      return {
        items: rows.map(mapChapter),
        total,
        page,
        pageSize: WORK_CHAPTER_PAGE_SIZE,
        totalPages: Math.ceil(total / WORK_CHAPTER_PAGE_SIZE),
      };
    });
  }

  async getPlanches(slug: string): Promise<PlancheDto[] | null> {
    return this.cached(`work:${slug}:planches`, async () => {
      const work = await this.prisma.work.findFirst({ where: { slug, ...PUBLIC_CONTENT } });
      if (!work) return null;

      // DR-4: chapterId:null excludes reader pages (Planche rows scoped to a Chapter) — this
      // grid is the work-level "Illustrations & planches" list only.
      const planches = await this.prisma.planche.findMany({ where: { workId: work.id, chapterId: null }, orderBy: { order: 'asc' } });
      return planches.map((p) => ({ id: p.id, image: p.image, caption: p.caption }));
    });
  }

  /** MR-1: may this viewer read the work's premium chapters (the chapter-access decision)? Never cached. */
  async isSupporter(accountId: string, slug: string): Promise<boolean> {
    const work = await this.prisma.work.findFirst({ where: { slug, ...PUBLIC_CONTENT }, select: { id: true } });
    return !!work && mayReadPremium(this.prisma, work.id, accountId);
  }

  /** H2: lightweight lookup so the controller can gate 18+ content on public listing routes. */
  async getAudienceRating(slug: string): Promise<string | null> {
    const work = await this.prisma.work.findFirst({
      where: { slug, ...PUBLIC_CONTENT },
      select: { audienceRating: true },
    });
    return work?.audienceRating ?? null;
  }

  /** AD-4: a revoked work reaches its current creators and the staff only. */
  mayViewHidden(viewerId: string | undefined, workId: string): Promise<boolean> {
    return mayViewHidden(this.prisma, viewerId, 'work', workId);
  }

  /** Fail-open Redis cache: any read/write error falls through to `fn` — never errors the request. */
  private async cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const hit = await this.redis.get(key);
    if (hit) return JSON.parse(hit) as T;
    const value = await fn();
    await this.redis.set(key, JSON.stringify(value), 'EX', CACHE_TTL_S);
    return value;
  }
}

interface CreatorRow {
  id: string;
  role: string;
  order: number;
  retiredAt?: Date | null;
  account: {
    id: string;
    displayName: string;
    profileSlug: string;
    avatar: string | null;
    profile: { city: string | null } | null;
  };
}

interface FundingGoalRow {
  id: string;
  title: string;
  description: string;
  targetCents: number;
  order: number;
}

interface ReviewRow {
  id: string;
  authorId: string | null;
  authorName: string;
  storyRating: number;
  artRating: number;
  text: string;
  status: string;
  createdAt: Date;
}

interface ReviewStats {
  _avg: { storyRating: number | null; artRating: number | null };
  _count: { _all: number };
}

interface WorkRow {
  id: string;
  slug: string;
  title: string;
  coverImage: string | null;
  genre: string;
  format: string;
  complete: boolean;
  audienceRating: string;
  publishedAt: Date | null;
  moderationStatus: string;
  synopsis: string | null;
  themes: string[];
  hashtags: string[];
  proseExcerpt: string | null;
  likeCount: number;
  readCount: number;
  favoriteCount: number;
  creators: CreatorRow[];
  fundingGoals: FundingGoalRow[];
  reviews: ReviewRow[];
  collectionItems?: CollectionItemRow[];
  _count?: { collectionItems: number };
  project?: { collabOpen: boolean; deletedAt: Date | null; archivedAt: Date | null } | null;
}

interface CollectionItemRow {
  order: number;
  illustration: { id: string; title: string; image: string | null; likeCount: number; category: string; genres: string[] };
}

interface ChapterRow {
  id: string;
  number: number;
  title: string | null;
  publishAt: Date;
  likeCount: number;
  premium: boolean;
  /** DR-3/DR-4 « N planches » — the chapter's reader pages (`Planche` rows with `chapterId` set). */
  _count: { pages: number };
}

function mapWorkDetail(work: WorkRow, chapterCount: number, stats: ReviewStats, monthlyCents: number, moderation: ContentModeration | null): WorkDetail {
  // CS-11: the credit block is per contribution: a former co-author keeps theirs, after the current team.
  const team = [...work.creators.filter((c) => !c.retiredAt), ...work.creators.filter((c) => c.retiredAt)].map(mapCreator);
  const fundingGoals = work.fundingGoals.map((g) => goalDto(g, monthlyCents));
  const reviews = work.reviews.map(mapReview);
  const ratingStoryAvg = stats._avg.storyRating ?? 0;
  const ratingArtAvg = stats._avg.artRating ?? 0;
  const ratingAvg = ratingOf(ratingStoryAvg, ratingArtAvg);

  return {
    id: work.id,
    slug: work.slug,
    title: work.title,
    cover: work.coverImage,
    genre: work.genre,
    themes: work.themes, // F-22: F-20 fr labels for the Œuvre clickable tag row
    format: work.format,
    complete: work.complete,
    audienceRating: work.audienceRating,
    // Derived, never stored — see work-meta.ts. The live `chapterCount` is the same number the
    // DÉTAILS sidebar shows, so the hero line and the sidebar can no longer disagree.
    meta: workMeta({ format: work.format, creators: work.creators, _count: work._count }, chapterCount),
    publishedAt: work.publishedAt ? work.publishedAt.toISOString() : null,
    synopsis: work.synopsis,
    hashtags: work.hashtags,
    proseExcerpt: work.format === 'Roman' ? work.proseExcerpt : null,
    likeCount: work.likeCount,
    readCount: work.readCount,
    favoriteCount: work.favoriteCount,
    ratingAvg,
    ratingStoryAvg,
    ratingArtAvg,
    reviewCount: stats._count._all,
    chapterCount,
    team,
    // MC-3 Mode B: « Rejoindre ce projet » is offered while the live project takes requests (CS-2 toggle).
    collabOpen: !!work.project && work.project.collabOpen && !work.project.deletedAt && !work.project.archivedAt,
    fundingGoals,
    reviews,
    // DR-12: member grid for a collection; null for every other format.
    // ponytail: unpaginated member grid, bounded by one artist's uploads; paginate past ~100.
    collectionItems: work.format === WORK_FORMAT_ILLUSTRATIONS ? (work.collectionItems ?? []).map(mapCollectionItem) : null,
    moderation,
  };
}

function mapCollectionItem(ci: CollectionItemRow): CollectionItemDto {
  return {
    id: ci.illustration.id,
    title: ci.illustration.title,
    thumbnail: ci.illustration.image,
    likeCount: ci.illustration.likeCount,
    category: ci.illustration.category,
    categoryLabel: galleryCategoryLabel(ci.illustration.category),
    order: ci.order,
    is18plus: hasPlus18Genre(ci.illustration.genres ?? []),
  };
}

function mapCreator(c: CreatorRow): WorkCreatorDto {
  return {
    id: c.account.id,
    name: c.account.displayName,
    slug: c.account.profileSlug,
    role: c.role,
    city: c.account.profile?.city ?? null,
    avatar: c.account.avatar,
    ...(c.retiredAt ? { former: true } : {}),
  };
}

function mapReview(r: ReviewRow): WorkReviewDto {
  return {
    id: r.id,
    authorId: r.authorId, // MC-10: enables per-viewer mute filtering in the controller
    authorName: r.authorName,
    storyRating: r.storyRating,
    artRating: r.artRating,
    text: r.status === 'hidden' ? '' : r.text,
    hidden: r.status === 'hidden',
  };
}

function mapChapter(c: ChapterRow) {
  // Viewer-agnostic (this payload is cached): premium ⇒ locked. The controller unlocks it per viewer
  // for an active supporter (MR-1).
  return {
    id: c.id,
    number: c.number,
    title: c.title,
    plancheCount: c._count.pages,
    publishedAt: c.publishAt.toISOString(),
    likeCount: c.likeCount,
    locked: c.premium,
    lockReason: c.premium ? 'premium' : null,
  };
}
