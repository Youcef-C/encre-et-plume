import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type {
  AdminContentItem,
  AdminContentResponse,
  ContentState,
  ContentStatusRequest,
  ContentStatusResponse,
  ContentType,
  ContentVisibilityFilter,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { NotificationsService } from '../notifications/notifications.service';
import { applyModeration } from './moderation';
import { PUBLIC_LIST_CACHES, contentOwnerIds, revokeNotices } from './visibility';

const PAGE_SIZE = 20;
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

  async setStatus(actorId: string, type: ContentType, id: string, dto: ContentStatusRequest): Promise<ContentStatusResponse> {
    const motif = dto.motif?.trim() || null;
    const hide = dto.action === 'revoke';
    if (hide && !motif) throw new BadRequestException('Indiquez le motif de la révocation.');
    if (!(await this.target(type, id))) throw new NotFoundException(NOT_FOUND[type]);
    await this.prisma.$transaction((tx) => applyModeration(tx, type, id, hide ? 'hide' : 'unhide', actorId, { note: motif }));
    await this.afterChange(type, id, hide, motif);
    // Built from what was just committed: no read after the commit that could turn it into a 500.
    return { id, type, moderation: hide ? { motif, at: new Date().toISOString() } : null };
  }

  /**
   * After a committed revoke or restore (here or from a report): drop the caches that would keep serving the
   * old state, then tell the creators. Nothing consequential is silent; the decision is committed and audited,
   * so a failure here is logged (ids only) and never answers 500.
   */
  async afterChange(type: ContentType, id: string, hidden: boolean, motif: string | null): Promise<void> {
    try {
      await this.sideEffects(type, id, hidden, motif);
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

  private async sideEffects(type: ContentType, id: string, hidden: boolean, motif: string | null): Promise<void> {
    const target = await this.target(type, id);
    if (!target) return;
    await this.dropCaches(type, [id]);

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

  /** GET /admin/content: published works or illustrations, newest first, with their moderation state. */
  async list(type: ContentType, filter: ContentVisibilityFilter, page: number): Promise<AdminContentResponse> {
    // ponytail: the open-report target ids load whole (one indexed query); fine while open reports stay in the thousands, else a SQL join.
    const open = await this.prisma.report.findMany({ where: { targetType: type, status: { in: ['queued', 'reviewing'] } }, select: { targetId: true } });
    const reports = new Map<string, number>();
    for (const r of open) reports.set(r.targetId, (reports.get(r.targetId) ?? 0) + 1);
    // The staff console is the one listing that shows revoked rows (moderation/visibility.ts).
    const where = { publishedAt: { not: null }, ...STATE_WHERE[filter]([...reports.keys()]) };
    const paging = { orderBy: [{ publishedAt: 'desc' as const }, { id: 'asc' as const }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE };

    let rows: Row[];
    let total: number;
    if (type === 'work') {
      const [works, n] = await Promise.all([
        this.prisma.work.findMany({
          where,
          ...paging,
          select: {
            id: true,
            slug: true,
            title: true,
            coverImage: true,
            moderationStatus: true,
            // Every credit (retired ones included), never an erased account's name.
            creators: { where: { account: { deletedAt: null } }, orderBy: { order: 'asc' }, select: { account: { select: { displayName: true } } } },
          },
        }),
        this.prisma.work.count({ where }),
      ]);
      rows = works.map((w) => ({ id: w.id, title: w.title, path: `/oeuvre/${w.slug}`, cover: w.coverImage, creatorNames: w.creators.map((c) => c.account.displayName), moderationStatus: w.moderationStatus }));
      total = n;
    } else {
      const [illustrations, n] = await Promise.all([
        this.prisma.illustration.findMany({ where, ...paging, select: { id: true, title: true, image: true, artistName: true, moderationStatus: true } }),
        this.prisma.illustration.count({ where }),
      ]);
      rows = illustrations.map((i) => ({ id: i.id, title: i.title, path: `/illustration/${i.id}`, cover: i.image, creatorNames: [i.artistName], moderationStatus: i.moderationStatus }));
      total = n;
    }

    const notices = await revokeNotices(this.prisma, type, rows.filter((r) => r.moderationStatus === 'hidden').map((r) => r.id));
    const items = rows.map(({ moderationStatus, ...r }): AdminContentItem => {
      const state: ContentState = moderationStatus === 'hidden' ? 'masque' : reports.has(r.id) ? 'signale' : 'visible';
      return { ...r, type, state, openReports: reports.get(r.id) ?? 0, moderation: notices.get(r.id) ?? null };
    });
    return { items, total, page, pageSize: PAGE_SIZE };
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
