import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  ARTICLE_BODY_MAX,
  ARTICLE_REJECTION_MAX,
  type AdminArticle,
  type AdminArticleItem,
  type AdminListResponse,
  ARTICLE_ADMIN_STATUSES,
  NEWS_CATEGORIES,
  type ArticleAdminStatus,
  type ArticlePreview,
  type ArticleWriteRequest,
  type NewsCategory,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { S3StorageService } from '../media/s3-storage.service';
import { onMediaCdn, richTextExcerpt, richTextLength, richTextReadMinutes, sanitizeRichText } from '../richtext/richtext';
import { dateRange, oneOf, pageArgs, type AdminListQuery, type AdminListSpec } from '../admin-list/admin-list';

export const ARTICLES_LIST_SPEC = {
  sorts: ['title', 'category', 'status', 'author', 'publishedAt', 'updatedAt', 'createdAt'],
  defaultSort: 'createdAt',
  defaultDir: 'desc',
  filters: ['status', 'category', 'mine', 'createdFrom', 'createdTo', 'publishedFrom', 'publishedTo'],
} as const satisfies AdminListSpec<string, string>;
const ARTICLE_STATUS_FR: Record<ArticleAdminStatus, string> = { draft: 'Brouillon', scheduled: 'Programmé', pending_review: "En attente d'approbation", published: 'Publié', unpublished: 'Dépublié' };
const NEWS_CATEGORY_FR: Record<NewsCategory, string> = { concours: 'Concours', a_chaud: 'À chaud', evenement: 'Événement' };
export type ArticlesListQuery = AdminListQuery<(typeof ARTICLES_LIST_SPEC.sorts)[number], (typeof ARTICLES_LIST_SPEC.filters)[number]>;
const STAFF = ['admin', 'maintainer'];

export interface ArticleActor { id: string; role: 'admin' | 'maintainer' | 'editor' }

type Row = {
  id: string; title: string; category: string; status: string; authorId: string | null; scheduledAt: Date | null; publishedAt: Date | null; updatedAt: Date; rejectionReason: string | null;
  author?: { id: string; displayName: string } | null; contest?: { id: string; title: string } | null;
};

const stateOf = (a: Pick<Row, 'status' | 'scheduledAt'>): ArticleAdminStatus => (a.status === 'draft' && a.scheduledAt ? 'scheduled' : (a.status as ArticleAdminStatus));
const include = { author: { select: { id: true, displayName: true } }, contest: { select: { id: true, title: true } } } as const;

function toItem(a: Row): AdminArticleItem {
  return {
    id: a.id, title: a.title, category: a.category as NewsCategory, status: stateOf(a), rejected: a.status === 'draft' && !!a.rejectionReason, author: a.author ? { id: a.author.id, displayName: a.author.displayName } : null, contest: a.contest ?? null,
    publishedAt: a.publishedAt?.toISOString() ?? null, scheduledAt: a.scheduledAt?.toISOString() ?? null, updatedAt: a.updatedAt.toISOString(),
  };
}

/**
 * AD-8: article authoring. Staff (maintainer, admin) write and publish; a verified editor drafts only an article tied to a
 * contest they own, which waits for an admin's approval and can never self-publish. The role is read from the DB on every
 * call (never from the request). Every change lands in `ArticleEvent` in the same transaction. Reads of the public feed
 * stay in `NewsService` (`status: 'published'` only), which serves the body as stored: it is sanitized here on every write.
 */
@Injectable()
export class ArticlesAdminService {
  private readonly logger = new Logger(ArticlesAdminService.name);

  constructor(private readonly prisma: PrismaService, private readonly queue: QueueService, private readonly storage: S3StorageService) {}

  async actor(accountId: string): Promise<ArticleActor> {
    const a = await this.prisma.account.findUnique({ where: { id: accountId }, select: { role: true, verified: true } });
    if (!a || (a.role !== 'editor' && !STAFF.includes(a.role)) || (a.role === 'editor' && !a.verified)) throw new ForbiddenException();
    return { id: accountId, role: a.role as ArticleActor['role'] };
  }

  private isStaff = (a: ArticleActor) => a.role !== 'editor';

  private async load(a: ArticleActor, id: string) {
    // An editor only ever sees their own: someone else's article is the same 404 as an unknown one.
    const row = await this.prisma.article.findFirst({ where: { id, ...(this.isStaff(a) ? {} : { authorId: a.id }) }, include });
    if (!row) throw new NotFoundException('Cet article est introuvable.');
    return row;
  }

  private async contestFor(a: ArticleActor, contestId: string) {
    const c = await this.prisma.contest.findFirst({ where: { id: contestId, ...(this.isStaff(a) ? {} : { organizerId: a.id }) }, select: { id: true } });
    if (!c) throw new NotFoundException('Ce concours est introuvable.');
  }

  /** The cover must live on the media CDN (F-10). Inline images off the CDN are dropped by the sanitizer. */
  private assertCover(coverImage: string | null | undefined): void {
    if (coverImage && !onMediaCdn(coverImage, this.storage.mediaBase)) throw new BadRequestException('Les images doivent être téléversées depuis la médiathèque du site.');
  }

  /** The stored body is the sanitized HTML; its limit, excerpt and reading time all come from its visible text. */
  private body(raw: string) {
    const body = sanitizeRichText(raw, { mediaBase: this.storage.mediaBase });
    const length = richTextLength(body);
    if (!length) throw new BadRequestException("Le corps de l'article est obligatoire.");
    if (length > ARTICLE_BODY_MAX) throw new BadRequestException('Le texte dépasse 50 000 caractères.');
    return { body, excerpt: richTextExcerpt(body), readMinutes: richTextReadMinutes(body) };
  }

  /** A verified editor's article is only ever published or scheduled by an admin (the approval, recorded as an `approve` event). Fixed at creation, never re-read from the author's current role. */
  private editorAuthored = (row: { authorKind: string }) => row.authorKind === 'editor';

  private futureDate(iso: string): Date {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime()) || d <= new Date()) throw new BadRequestException('La date de publication doit être dans le futur.');
    return d;
  }

  /** Best-effort, through the fan-out queue: the decision is already committed. */
  /** Keyed on the decision's audit event: a retried request never notifies twice, two decisions never collide. */
  private async tellEditor(row: { id: string; authorId: string | null }, message: string, eventId: string): Promise<void> {
    if (!row.authorId) return;
    try {
      await this.queue.enqueue('notifications-fanout', 'article-review', { recipientId: row.authorId, type: 'article_review', refId: row.id, message }, { idempotencyKey: `article-review-${row.id}-${eventId}` });
    } catch {
      this.logger.warn(`Article review notification enqueue failed for article ${row.id}`);
    }
  }

  private event(tx: Prisma.TransactionClient, article: { id: string; title: string }, actorId: string | null, action: string, detail?: Prisma.InputJsonValue) {
    return tx.articleEvent.create({ data: { articleId: article.id, articleTitle: article.title, actorId, action, detail } });
  }

  private listWhere(a: ArticleActor, q: ArticlesListQuery): Prisma.ArticleWhereInput {
    const status = oneOf(q.filters.status, ARTICLE_ADMIN_STATUSES, 'status');
    const category = oneOf(q.filters.category, NEWS_CATEGORIES, 'category');
    const mine = oneOf(q.filters.mine, ['true'] as const, 'mine');
    const published = dateRange(q.filters, 'published');
    const created = dateRange(q.filters, 'created');
    const contains = (v: string) => ({ contains: v, mode: 'insensitive' as const });
    const byStatus = (s: (typeof ARTICLE_ADMIN_STATUSES)[number]): Prisma.ArticleWhereInput =>
      s === 'scheduled' ? { status: 'draft', scheduledAt: { not: null } } : s === 'draft' ? { status: 'draft', scheduledAt: null } : { status: s };
    const and: Prisma.ArticleWhereInput[] = [
      ...(status ? [{ OR: status.map(byStatus) }] : []),
      ...(category ? [{ category: { in: category } }] : []),
      ...(published ? [{ publishedAt: published }] : []),
      ...(created ? [{ createdAt: created }] : []),
      ...(q.ids ? [{ id: { in: q.ids } }] : []),
      ...(q.q ? [{ OR: [{ title: contains(q.q) }, { author: { displayName: contains(q.q) } }] }] : []),
    ];
    // `mine`: the caller's own (PE-6 « Lier un article existant »); an editor only ever lists their own anyway.
    return { ...(this.isStaff(a) && !mine ? {} : { authorId: a.id }), ...(and.length ? { AND: and } : {}) };
  }

  private listOrder(q: ArticlesListQuery): Prisma.ArticleOrderByWithRelationInput[] {
    return [q.sort === 'author' ? { author: { displayName: q.dir } } : { [q.sort]: q.dir }, { id: 'desc' }];
  }

  async list(a: ArticleActor, q: ArticlesListQuery): Promise<AdminListResponse<AdminArticleItem>> {
    const where = this.listWhere(a, q);
    const [rows, total] = await Promise.all([
      this.prisma.article.findMany({ where, orderBy: this.listOrder(q), ...pageArgs(q), include }),
      this.prisma.article.count({ where }),
    ]);
    return { items: rows.map(toItem), page: q.page, size: q.size, total };
  }

  /** The staff export: a CSV never leaves to a publisher (the controller refuses the role before this). */
  count(a: ArticleActor, q: ArticlesListQuery): Promise<number> {
    return this.prisma.article.count({ where: this.listWhere(a, q) });
  }

  async exportRows(a: ArticleActor, q: ArticlesListQuery, skip: number, take: number): Promise<(string | Date | null)[][]> {
    const rows = await this.prisma.article.findMany({ where: this.listWhere(a, q), orderBy: this.listOrder(q), skip, take, include });
    return rows.map((r) => [r.title, ARTICLE_STATUS_FR[stateOf(r)], NEWS_CATEGORY_FR[r.category as NewsCategory], r.author?.displayName ?? null, r.contest?.title ?? null, r.createdAt, r.publishedAt, r.scheduledAt]);
  }

  async get(a: ArticleActor, id: string): Promise<AdminArticle> {
    const row = await this.load(a, id);
    const events = await this.prisma.articleEvent.findMany({ where: { articleId: id }, orderBy: { id: 'asc' }, take: 200, include: { actor: { select: { id: true, displayName: true } } } });
    return {
      ...toItem(row), body: row.body, coverImage: row.coverImage, readMinutes: row.readMinutes, rejectionReason: row.rejectionReason,
      events: events.map((e) => ({ id: e.id, action: e.action, actor: e.actor, createdAt: e.createdAt.toISOString() })),
    };
  }

  /** What the editor's live « Aperçu » shows: the same sanitizer as a save, so what is previewed is what publishes. */
  preview(raw: string): ArticlePreview {
    const bodyHtml = sanitizeRichText(raw, { mediaBase: this.storage.mediaBase });
    return { bodyHtml, readMinutes: richTextReadMinutes(bodyHtml) };
  }

  async create(a: ArticleActor, dto: ArticleWriteRequest): Promise<AdminArticle> {
    if (!this.isStaff(a) && !dto.contestId) throw new ForbiddenException("Un article d'éditeur doit être lié à l'un de vos concours.");
    if (!this.isStaff(a) && dto.scheduledAt) throw new ForbiddenException('Seule la rédaction programme une publication.');
    if (dto.contestId) await this.contestFor(a, dto.contestId);
    this.assertCover(dto.coverImage);
    const text = this.body(dto.body);
    const scheduledAt = dto.scheduledAt ? this.futureDate(dto.scheduledAt) : null;
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.article.create({
        data: {
          title: dto.title.trim(), category: dto.category, ...text,
          coverImage: dto.coverImage ?? null, contestId: dto.contestId ?? null, authorId: a.id, scheduledAt,
          status: this.isStaff(a) ? 'draft' : 'pending_review', authorKind: this.isStaff(a) ? 'staff' : 'editor',
        },
      });
      await this.event(tx, created, a.id, 'create');
      return created;
    });
    return this.get(a, row.id);
  }

  async update(a: ArticleActor, id: string, dto: Partial<ArticleWriteRequest>): Promise<AdminArticle> {
    const cur = await this.load(a, id);
    const staff = this.isStaff(a);
    if (!staff && cur.status !== 'draft' && cur.status !== 'pending_review') throw new ConflictException('Cet article est publié : seule la rédaction peut le modifier.');
    if (!staff && dto.scheduledAt !== undefined) throw new ForbiddenException('Seule la rédaction programme une publication.');
    if (dto.contestId) await this.contestFor(a, dto.contestId);
    this.assertCover(dto.coverImage);
    if (!staff && dto.contestId === null) throw new ForbiddenException("Un article d'éditeur doit rester lié à l'un de vos concours.");
    const data: Prisma.ArticleUncheckedUpdateInput = {};
    if (dto.title !== undefined) data.title = dto.title.trim();
    if (dto.category !== undefined) data.category = dto.category;
    if (dto.coverImage !== undefined) data.coverImage = dto.coverImage;
    if (dto.contestId !== undefined) data.contestId = dto.contestId;
    if (dto.body !== undefined) Object.assign(data, this.body(dto.body));
    if (dto.scheduledAt !== undefined) {
      if (dto.scheduledAt && this.editorAuthored(cur) && a.role !== 'admin') throw new ForbiddenException("Seule l'administration programme l'article d'un éditeur.");
      if (cur.status !== 'draft') throw new ConflictException('Seul un brouillon peut être programmé.');
      data.scheduledAt = dto.scheduledAt ? this.futureDate(dto.scheduledAt) : null;
    }
    // An editor editing a rejected draft sends it back for review.
    const resubmit = !staff && cur.status === 'draft';
    if (resubmit) Object.assign(data, { status: 'pending_review', rejectionReason: null, scheduledAt: null });
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.article.updateMany({ where: { id, status: cur.status }, data });
      if (!res.count) throw new ConflictException("L'article a changé entre-temps, rechargez la page.");
      await this.event(tx, { id, title: dto.title?.trim() ?? cur.title }, a.id, resubmit ? 'submit' : 'update', { fields: Object.keys(dto) });
    });
    return this.get(a, id);
  }

  /** Staff publish a draft (now, or at `scheduledAt`) or republish an unpublished one. An editor's article needs an admin: publishing or scheduling it IS the approval. */
  async publish(a: ArticleActor, id: string, scheduledAt?: string | null): Promise<AdminArticle> {
    if (!this.isStaff(a)) throw new ForbiddenException();
    const cur = await this.load(a, id);
    if (cur.status === 'published') throw new ConflictException('Cet article est déjà publié.');
    const approving = this.editorAuthored(cur);
    if (approving && a.role !== 'admin') throw new ForbiddenException("Seule l'administration approuve l'article d'un éditeur.");
    const later = scheduledAt ? this.futureDate(scheduledAt) : null;
    if (later && cur.status !== 'draft') throw new ConflictException('Seul un brouillon peut être programmé.');
    const ev = await this.prisma.$transaction(async (tx) => {
      const res = await tx.article.updateMany({
        where: { id, status: cur.status },
        data: later
          ? { scheduledAt: later, ...(approving ? { reviewedById: a.id, rejectionReason: null } : {}) }
          : { status: 'published', publishedAt: cur.publishedAt ?? new Date(), scheduledAt: null, ...(approving ? { reviewedById: a.id, rejectionReason: null } : {}) },
      });
      if (!res.count) throw new ConflictException("L'article a changé entre-temps, rechargez la page.");
      return this.event(tx, cur, a.id, approving ? 'approve' : later ? 'schedule' : 'publish', later ? { scheduledAt: later.toISOString() } : undefined);
    });
    if (approving) await this.tellEditor(cur, later ? `Votre article « ${cur.title} » a été approuvé, publication le ${later.toLocaleDateString('fr-FR')}.` : `Votre article « ${cur.title} » a été approuvé et publié.`, ev.id);
    return this.get(a, id);
  }

  async unpublish(a: ArticleActor, id: string): Promise<AdminArticle> {
    if (!this.isStaff(a)) throw new ForbiddenException();
    const cur = await this.load(a, id);
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.article.updateMany({ where: { id, status: 'published' }, data: { status: 'unpublished' } });
      if (!res.count) throw new ConflictException("Cet article n'est pas publié.");
      await this.event(tx, cur, a.id, 'unpublish');
    });
    return this.get(a, id);
  }

  /** Admin only: back to the editor as a draft, with the reason. */
  async reject(a: ArticleActor, id: string, reason: string): Promise<AdminArticle> {
    if (a.role !== 'admin') throw new ForbiddenException();
    const motif = reason.trim();
    if (!motif || motif.length > ARTICLE_REJECTION_MAX) throw new BadRequestException(`Indiquez un motif (${ARTICLE_REJECTION_MAX} caractères au plus).`);
    const cur = await this.load(a, id);
    const ev = await this.prisma.$transaction(async (tx) => {
      const res = await tx.article.updateMany({ where: { id, status: 'pending_review' }, data: { status: 'draft', reviewedById: a.id, rejectionReason: motif } });
      if (!res.count) throw new ConflictException("Cet article n'est pas en attente d'approbation.");
      return this.event(tx, cur, a.id, 'reject', { reason: motif });
    });
    await this.tellEditor(cur, `Votre article « ${cur.title} » a été refusé : ${motif}`, ev.id);
    return this.get(a, id);
  }

  async remove(a: ArticleActor, id: string): Promise<void> {
    const cur = await this.load(a, id);
    if (!this.isStaff(a) && cur.status !== 'draft' && cur.status !== 'pending_review') throw new ConflictException('Cet article est publié : seule la rédaction peut le supprimer.');
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.article.deleteMany({ where: { id, status: cur.status } });
      if (!res.count) throw new ConflictException("L'article a changé entre-temps, rechargez la page.");
      await this.event(tx, cur, a.id, 'delete');
    });
  }
}

/** The 10-minute sweep: publish every scheduled draft whose date has come. Idempotent (the status guard), one audit row each (publish, or unschedule when an editor article lacks its approval), actor null = the scheduler. */
export async function publishDueArticles(prisma: PrismaService, limit = 100): Promise<number> {
  const due = await prisma.article.findMany({
    where: { status: 'draft', scheduledAt: { lte: new Date() } }, orderBy: { id: 'asc' }, take: limit,
    select: { id: true, title: true, scheduledAt: true, authorKind: true },
  });
  let n = 0;
  for (const d of due) {
    // An editor's article goes out only on an admin's recorded approval; without one the schedule is dropped, never honoured.
    const unapproved = d.authorKind === 'editor' && !(await prisma.articleEvent.findFirst({ where: { articleId: d.id, action: 'approve' }, select: { id: true } }));
    await prisma.$transaction(async (tx) => {
      const res = await tx.article.updateMany({
        where: { id: d.id, status: 'draft', scheduledAt: { not: null } },
        data: unapproved ? { scheduledAt: null } : { status: 'published', publishedAt: d.scheduledAt, scheduledAt: null },
      });
      if (!res.count) return;
      await tx.articleEvent.create({
        data: { articleId: d.id, articleTitle: d.title, actorId: null, ...(unapproved ? { action: 'unschedule', detail: { reason: 'not_approved' } } : { action: 'publish', detail: { scheduled: true } }) },
      });
      if (!unapproved) n++;
    });
  }
  return n;
}
