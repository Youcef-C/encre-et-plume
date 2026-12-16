import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { NEWS_CATEGORY_QUERY, type NewsArticle, type NewsCategory, type NewsFeedResponse, type NewsListItem } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';

const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 50;

const CATEGORY_BY_QUERY = Object.fromEntries(Object.entries(NEWS_CATEGORY_QUERY).map(([k, v]) => [v, k])) as Record<string, NewsCategory>;

const listSelect = { id: true, title: true, category: true, excerpt: true, coverImage: true, publishedAt: true, createdAt: true } as const;

function toItem(a: { id: string; title: string; category: string; excerpt: string; coverImage: string | null; publishedAt: Date | null; createdAt: Date }): NewsListItem {
  return {
    id: a.id,
    title: a.title,
    category: a.category as NewsCategory,
    excerpt: a.excerpt,
    coverImage: a.coverImage,
    publishedAt: (a.publishedAt ?? a.createdAt).toISOString(),
  };
}

/** PUB-8 public news. Only `published` rows are ever read here; drafts never resolve. */
@Injectable()
export class NewsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(opts: { category?: string; cursor?: string; limit?: number }): Promise<NewsFeedResponse> {
    let category: NewsCategory | undefined;
    if (opts.category) {
      category = CATEGORY_BY_QUERY[opts.category];
      if (!category) throw new BadRequestException('Catégorie inconnue.');
    }
    const take = Math.min(Math.max(opts.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
    const rows = await this.prisma.article.findMany({
      where: { status: 'published', ...(category ? { category } : {}) },
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
      select: listSelect,
    });
    const page = rows.slice(0, take);
    return { items: page.map(toItem), nextCursor: rows.length > take ? page[take - 1].id : null };
  }

  async get(id: string): Promise<NewsArticle> {
    const a = await this.prisma.article.findFirst({
      where: { id, status: 'published' },
      select: {
        ...listSelect,
        body: true,
        readMinutes: true,
        author: { select: { id: true, displayName: true, avatar: true, profileSlug: true } },
        contest: { select: { id: true, title: true, theme: true, endsAt: true, prizes: true, href: true, publishedAt: true } },
      },
    });
    if (!a) throw new NotFoundException('Cet article est introuvable.');
    return {
      ...toItem(a),
      body: a.body,
      bodyHtml: a.body, // sanitized on every write (AD-8 richtext), served as stored
      readMinutes: a.readMinutes,
      author: a.author,
      // A draft contest is not public: its article shows no sidebar.
      contest: a.contest?.publishedAt ? { id: a.contest.id, title: a.contest.title, theme: a.contest.theme, prizes: a.contest.prizes, href: a.contest.href, endsAt: a.contest.endsAt?.toISOString() ?? null } : null,
    };
  }
}
