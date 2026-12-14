// AD-8: article & news management contracts (staff and verified editors). Labels live in apps/web/lib/news.ts.
import type { NewsCategory } from './news.js';

export const ARTICLE_TITLE_MAX = 140;
export const ARTICLE_BODY_MAX = 50_000;
export const ARTICLE_REJECTION_MAX = 500;

/**
 * `scheduled` is a derived state: a `draft` that carries a publication date. `unpublished` = taken down by staff (public reads
 * stop, it can be published again). An article written by a verified editor is only ever published or scheduled by an admin.
 */
export const ARTICLE_ADMIN_STATUSES = ['draft', 'scheduled', 'pending_review', 'published', 'unpublished'] as const;
export type ArticleAdminStatus = (typeof ARTICLE_ADMIN_STATUSES)[number];

export interface AdminArticleItem {
  id: string;
  title: string;
  category: NewsCategory;
  status: ArticleAdminStatus;
  /** A draft an admin sent back to its editor (the reason is in the detail). */
  rejected: boolean;
  author: { id: string; displayName: string } | null;
  contest: { id: string; title: string } | null;
  publishedAt: string | null;
  scheduledAt: string | null;
  updatedAt: string;
}

export interface AdminArticleEvent {
  id: string;
  action: string;
  actor: { id: string; displayName: string } | null;
  createdAt: string;
}

export interface AdminArticle extends AdminArticleItem {
  body: string;
  coverImage: string | null;
  readMinutes: number;
  rejectionReason: string | null;
  events: AdminArticleEvent[];
}

export interface AdminArticlesResponse {
  items: AdminArticleItem[];
  nextCursor: string | null;
}

export interface ArticleWriteRequest {
  title: string;
  category: NewsCategory;
  body: string;
  coverImage?: string | null;
  contestId?: string | null;
  /** Staff only: ISO date in the future; `null` clears the schedule. */
  scheduledAt?: string | null;
}

export interface ArticlePreview {
  bodyHtml: string;
  readMinutes: number;
}
