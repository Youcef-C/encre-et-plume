import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  CONTENT_BULK_STATUSES,
  CONTENT_TYPES,
  CONTENT_VISIBILITY_LABEL,
  type AdminContentItem,
  type AdminListResponse,
  type ContentBulkStatus,
  type ContentState,
  ContentStatusRequest,
  ContentStatusResponse,
  ContentType,
  ContentVisibilityFilter,
} from '@encre-et-plume/shared';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { NotificationsService } from '../notifications/notifications.service';
import { oneOf, pageArgs, runBulk, type AdminListQuery, type AdminListSpec } from '../admin-list/admin-list';
import { applyModeration } from './moderation';
import { PUBLIC_LIST_CACHES, contentOwnerIds, revokeNotices } from './visibility';

export const CONTENT_LIST_SPEC = {
  sorts: ['publishedAt', 'title'],
  defaultSort: 'publishedAt',
  defaultDir: 'desc',
  filters: ['type', 'visibility'],
} as const satisfies AdminListSpec<string, string>;
export type ContentListQuery = AdminListQuery<(typeof CONTENT_LIST_SPEC.sorts)[number], (typeof CONTENT_LIST_SPEC.filters)[number]>;
const VISIBILITIES = ['visible', 'signale', 'masque'] as const;
const NOUN: Record<ContentType, string> = { work: 'Votre œuvre', illustration: 'Votre illustration' };
const NOT_FOUND: Record<ContentType, string> = { work: 'Œuvre introuvable', illustration: 'Illustration introuvable' };

/** « Signalé » = at least one open report (AD-2); the filters partition every published row on the same states. */
const STATE_WHERE: Record<ContentVisibilityFilter, (reported: string[]) => object> = {
  tous: () => ({}),
  visible: (reported) => ({ moderationStatus: 'visible', id: { notIn: reported } }),
  signale: (reported) => ({ moderationStatus: 'visible', id: { in: reported } }),
  masque: () => ({ moderationStatus: 'hidden' }),
};

interface Row {
  id: string;
  title: string;
  path: string;
  cover: string | null;
  creatorNames: string[];
  publishedAt: Date | null;
  moderationStatus: string;
}

/**
 * AD-4: revoke / restore a work or an illustration (the admin bar on the content page, the « Contenus »
 * console) and the console listing. The state change goes through AD-5's applyModeration (one conditional
 * update + an append-only ModerationAction row carrying the motif), so a report decision (AD-2) shares the
 * same path. Reversible, nothing is deleted: credits (WorkCreator) and earned revenue are never touched.
 */
@Injectable()
export class ContentModerationService {
  private readonly logger = new Logger(ContentModerationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly notifications: NotificationsService,
  ) {}

  async setStatus(actorId: string, type: ContentType, id: string, dto: ContentStatusRequest, opts: { skipCaches?: boolean } = {}): Promise<ContentStatusResponse> {
    const motif = dto.motif?.trim() || null;
    const hide = dto.action === 'revoke';
    if (hide && !motif) throw new BadRequestException('Indiquez le motif de la révocation.');
    if (!(await this.target(type, id))) throw new NotFoundException(NOT_FOUND[type]);
    await this.prisma.$transaction((tx) => applyModeration(tx, type, id, hide ? 'hide' : 'unhide', actorId, { note: motif }));
    await this.afterChange(type, id, hide, motif, opts.skipCaches);
    // Built from what was just committed: no read after the commit that could turn it into a 500.
    return { id, type, moderation: hide ? { motif, at: new Date().toISOString() } : null };
  }

  /**
   * After a committed revoke or restore (here or from a report): drop the caches that would keep serving the
   * old state, then tell the creators. Nothing consequential is silent; the decision is committed and audited,
   * so a failure here is logged (ids only) and never answers 500.
   */
  async afterChange(type: ContentType, id: string, hidden: boolean, motif: string | null, skipCaches = false): Promise<void> {
    try {
      await this.sideEffects(type, id, hidden, motif, skipCaches);
    } catch (e) {
      this.logger.error(`moderation side effects failed for ${type} ${id}: ${(e as Error).message}`);
    }
  }

  /**
   * Drop the caches that would keep serving the old state of these works or illustrations: their own page (an
   * illustration's collections), the chapter/planche lists and the 60 s public lists. Shared with AD-6's ban cascade.
   */
  async dropCaches(type: ContentType, ids: string[]): Promise<void> {
    for (const id of ids) {
      const target = await this.target(type, id);
      if (!target) continue;
      for (const slug of target.pageSlugs) await this.redis.del(`work:${slug}`);
      if (type === 'work') await this.redis.delByPattern(`work:${target.pageSlugs[0]}:*`); // chapters + planches lists
    }
    if (ids.length) for (const pattern of PUBLIC_LIST_CACHES) await this.redis.delByPattern(pattern);
  }

  private async sideEffects(type: ContentType, id: string, hidden: boolean, motif: string | null, skipCaches: boolean): Promise<void> {
    const target = await this.target(type, id);
    if (!target) return;
    if (!skipCaches) await this.dropCaches(type, [id]);

    const message = hidden
      ? `${NOUN[type]} « ${target.title} » a été révoquée par l'équipe éditoriale : elle n'est plus visible du public, rien n'est supprimé.${motif ? ` Motif : ${motif}` : ''}`
      : `${NOUN[type]} « ${target.title} » est de nouveau visible.`;
    for (const recipientId of await contentOwnerIds(this.prisma, type, id)) {
      try {
        await this.notifications.create({ recipientId, type: 'moderation', refId: id, message });
      } catch {
        /* best-effort: the decision is committed and audited */
      }
    }
  }

  /** « Masquer » / « Rétablir » on many contents: the single `setStatus`, one by one (the reason is required). */
  async bulk(actorId: string, status: ContentBulkStatus, reason: string, ids: { type: ContentType; id: string }[]) {
    const motif = reason.trim();
    if (!motif) throw new BadRequestException('Un motif est requis.');
    if (!CONTENT_BULK_STATUSES.includes(status)) throw new BadRequestException('Statut invalide.');
    const typeOf = new Map(ids.map((i) => [i.id, i.type]));
    // The caches (keyspace scans) are dropped once per type after the loop, not once per item.
    const changed: Record<ContentType, string[]> = { work: [], illustration: [] };
    const result = await runBulk([...typeOf.keys()], async (id) => {
      const type = typeOf.get(id)!;
      await this.setStatus(actorId, type, id, { action: status === 'hidden' ? 'revoke' : 'restore', motif }, { skipCaches: true });
      changed[type].push(id);
    });
    for (const type of CONTENT_TYPES) {
      if (!changed[type].length) continue;
      try {
        await this.dropCaches(type, changed[type]);
      } catch (e) {
        this.logger.error(`bulk cache drop failed for ${type}: ${(e as Error).message}`);
      }
    }
    return result;
  }

  /** One type per list (works by default); the visibility states are or-ed. */
  private async scope(q: ContentListQuery): Promise<{ type: ContentType; where: Prisma.WorkWhereInput; reports: Map<string, number> }> {
    const types = oneOf(q.filters.type, CONTENT_TYPES, 'type');
    if (types && types.length !== 1) throw new BadRequestException('Filtre invalide : type');
    const type = types?.[0] ?? 'work';
    const states = oneOf(q.filters.visibility, VISIBILITIES, 'visibility');
    // ponytail: the open-report target ids load whole (one indexed query); fine while open reports stay in the thousands, else a SQL join.
    const open = await this.prisma.report.findMany({ where: { targetType: type, status: { in: ['queued', 'reviewing'] } }, select: { targetId: true } });
    const reports = new Map<string, number>();
    for (const r of open) reports.set(r.targetId, (reports.get(r.targetId) ?? 0) + 1);
    // The staff console is the one listing that shows revoked rows (moderation/visibility.ts).
    const where: Prisma.WorkWhereInput = {
      publishedAt: { not: null },
      ...(states ? { OR: states.map((st) => STATE_WHERE[st]([...reports.keys()])) } : {}),
      ...(q.q ? { title: { contains: q.q, mode: 'insensitive' as const } } : {}),
      ...(q.ids ? { id: { in: q.ids } } : {}),
    };
    return { type, where, reports };
  }

  async count(q: ContentListQuery): Promise<number> {
    const { type, where } = await this.scope(q);
    return type === 'work' ? this.prisma.work.count({ where }) : this.prisma.illustration.count({ where: where as Prisma.IllustrationWhereInput });
  }

  /** GET /admin/content: published works or illustrations with their moderation state. */
  async list(q: ContentListQuery): Promise<AdminListResponse<AdminContentItem>> {
    const { type, where, reports } = await this.scope(q);
    const { items, total } = await this.rows(q, type, where, reports, pageArgs(q));
    return { items, total, page: q.page, size: q.size };
  }

  /** CSV rows: the table's columns (title, credits, state; the motif stays on screen). */
  async exportRows(q: ContentListQuery, skip: number, take: number): Promise<(string | Date | null)[][]> {
    const { type, where, reports } = await this.scope(q);
    const { items } = await this.rows(q, type, where, reports, { skip, take }, true);
    return items.map((i) => [i.publishedAt ? new Date(i.publishedAt) : null, i.title, i.creatorNames.join(', '), CONTENT_VISIBILITY_LABEL[i.state]]);
  }

  private async rows(q: ContentListQuery, type: ContentType, where: Prisma.WorkWhereInput, reports: Map<string, number>, paging: { skip: number; take: number }, skipCount = false) {
    const orderBy = [{ [q.sort]: q.dir }, { id: 'asc' as const }];
    let rows: Row[];
    let total = 0;
    if (type === 'work') {
      const [works, n] = await Promise.all([
        this.prisma.work.findMany({
          where,
          orderBy,
          ...paging,
          select: {
            id: true,
            slug: true,
            title: true,
            coverImage: true,
            publishedAt: true,
            moderationStatus: true,
            // Every credit (retired ones included), never an erased account's name.
            creators: { where: { account: { deletedAt: null } }, orderBy: { order: 'asc' }, select: { account: { select: { displayName: true } } } },
          },
        }),
        skipCount ? 0 : this.prisma.work.count({ where }),
      ]);
      rows = works.map((w) => ({ id: w.id, title: w.title, path: `/oeuvre/${w.slug}`, cover: w.coverImage, publishedAt: w.publishedAt, creatorNames: w.creators.map((c) => c.account.displayName), moderationStatus: w.moderationStatus }));
      total = n;
    } else {
      const ill = where as Prisma.IllustrationWhereInput;
      const [illustrations, n] = await Promise.all([
        this.prisma.illustration.findMany({ where: ill, orderBy, ...paging, select: { id: true, title: true, image: true, publishedAt: true, artistName: true, moderationStatus: true } }),
        skipCount ? 0 : this.prisma.illustration.count({ where: ill }),
      ]);
      rows = illustrations.map((i) => ({ id: i.id, title: i.title, path: `/illustration/${i.id}`, cover: i.image, publishedAt: i.publishedAt, creatorNames: [i.artistName], moderationStatus: i.moderationStatus }));
      total = n;
    }

    const notices = await revokeNotices(this.prisma, type, rows.filter((r) => r.moderationStatus === 'hidden').map((r) => r.id));
    const items = rows.map(({ moderationStatus, publishedAt, ...r }): AdminContentItem => {
      const state: ContentState = moderationStatus === 'hidden' ? 'masque' : reports.has(r.id) ? 'signale' : 'visible';
      return { ...r, publishedAt: publishedAt?.toISOString() ?? null, type, state, openReports: reports.get(r.id) ?? 0, moderation: notices.get(r.id) ?? null };
    });
    return { items, total };
  }

  /**
   * A published work or illustration (a draft is never moderated: nothing public to take down) with its title
   * and the page caches to drop: the work's own page, or every collection an illustration belongs to.
   */
  private async target(type: ContentType, id: string): Promise<{ title: string; pageSlugs: string[] } | null> {
    const where = { id, publishedAt: { not: null } };
    if (type === 'work') {
      const w = await this.prisma.work.findFirst({ where, select: { title: true, slug: true } });
      return w && { title: w.title, pageSlugs: [w.slug] };
    }
    const i = await this.prisma.illustration.findFirst({ where, select: { title: true } });
    if (!i) return null;
    const memberships = await this.prisma.illustrationCollection.findMany({ where: { illustrationId: id }, select: { work: { select: { slug: true } } } });
    return { title: i.title, pageSlugs: memberships.map((m) => m.work.slug) };
  }
}
