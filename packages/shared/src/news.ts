// PUB-8: public news feed ("Actualités") + article contracts. Labels live in apps/web/lib/news.ts.
import type { AnnouncementType } from './home.js';

/** Same three badges as the home ribbon, so one vocabulary. */
export const NEWS_CATEGORIES = ['concours', 'a_chaud', 'evenement'] as const;
export type NewsCategory = AnnouncementType;

/** URL form of `a_chaud` in `GET /news?category=` (the story's `a-chaud`). */
export const NEWS_CATEGORY_QUERY: Record<NewsCategory, string> = {
  concours: 'concours',
  a_chaud: 'a-chaud',
  evenement: 'evenement',
};

export interface NewsListItem {
  id: string;
  title: string;
  category: NewsCategory;
  excerpt: string;
  coverImage: string | null;
  publishedAt: string;
}

export interface NewsFeedResponse {
  items: NewsListItem[];
  nextCursor: string | null;
}

export interface NewsLinkedContest {
  id: string;
  title: string;
  theme: string | null;
  endsAt: string | null;
  prizes: string[];
  href: string;
}

export interface NewsArticle extends NewsListItem {
  /** Markdown source. */
  body: string;
  /** The body rendered and sanitized server-side: the only HTML the page injects. */
  bodyHtml: string;
  readMinutes: number;
  author: { id: string; displayName: string; avatar: string | null; profileSlug: string } | null;
  contest: NewsLinkedContest | null;
}
