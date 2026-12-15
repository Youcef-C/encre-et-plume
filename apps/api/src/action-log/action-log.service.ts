import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  ACTION_LOG_MAX_LIMIT,
  ACTION_LOG_PAGE_SIZE,
  type ActionLogPage,
  type ActionLogPeopleResponse,
  type ActionLogQuery,
  type ActionType,
  type UserActionLogItem,
  type UserRole,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';

const USER_AGENT_MAX = 300;
const PEOPLE_MAX = 20;

export interface ActionLogEntry {
  actorId: string;
  action: ActionType;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Prisma.InputJsonObject;
  ip?: string | null;
  userAgent?: string | null;
}

/** The request context the story asks for on session events (ip + user agent). */
export const clientOf = (req: { ip?: string; headers: Record<string, string | string[] | undefined> }) => ({
  ip: req.ip ?? null,
  userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
});

/**
 * AD-10. `record()` is the seam for actions that have no audit record of their own (session events, profile and
 * preference edits, MR-4 subscription changes); `recordOrFail()` its fail-closed form (AD-11 staff reads of messages). Every audit record (role change, report decision, moderation,
 * sanction, appeal, editor verification, contest decision, group change, contract status, article action) is
 * mirrored by a Postgres trigger instead, in its own transaction (migrations 20261216400000, 20261219000000 and 20261219100000):
 * callers never write those twice.
 */
@Injectable()
export class ActionLogService {
  private readonly logger = new Logger(ActionLogService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Best-effort: a logging failure never blocks or breaks the request it records. Never rejects. */
  async record(e: ActionLogEntry): Promise<void> {
    try {
      await this.recordOrFail(e);
    } catch (err) {
      // The code or class only: a driver message can quote the row (ids, the ip).
      const kind = (err as { code?: string }).code ?? (err as Error)?.constructor?.name ?? 'Error';
      this.logger.warn(`action log '${e.action}' not recorded: ${kind}`);
    }
  }

  /**
   * Fail-closed: for a read that must never happen unlogged (AD-11 staff access to private messages). Rejects
   * when the row is not written; the caller then serves nothing.
   */
  async recordOrFail(e: ActionLogEntry): Promise<void> {
    await this.prisma.userActionLog.create({
      data: {
        actorId: e.actorId,
        action: e.action,
        targetType: e.targetType ?? null,
        targetId: e.targetId ?? null,
        metadata: e.metadata,
        ip: e.ip ?? null,
        userAgent: e.userAgent?.slice(0, USER_AGENT_MAX) ?? null,
      },
    });
  }

  /** One person's log, newest first. `own` = the person reads it (the « Mes sanctions » link is theirs). */
  async page(actorId: string, q: ActionLogQuery, own: boolean): Promise<ActionLogPage> {
    const page = Math.max(1, q.page ?? 1);
    const pageSize = Math.min(ACTION_LOG_MAX_LIMIT, Math.max(1, q.limit ?? ACTION_LOG_PAGE_SIZE));
    const where: Prisma.UserActionLogWhereInput = {
      actorId,
      ...(q.action ? { action: q.action } : {}),
      ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.userActionLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.userActionLog.count({ where }),
    ]);
    const hrefs = await this.targetHrefs(rows, own);
    return {
      items: rows.map(
        (r): UserActionLogItem => ({
          id: r.id,
          action: r.action as ActionType,
          targetType: r.targetType,
          targetId: r.targetId,
          targetHref: hrefs(r),
          metadata: (r.metadata as Record<string, unknown> | null) ?? null,
          ip: r.ip,
          userAgent: r.userAgent,
          createdAt: r.createdAt.toISOString(),
        }),
      ),
      page,
      pageSize,
      total,
    };
  }

  /**
   * GET /admin/users/:id/action-log. An unknown or erased account (its rows lost their actor) is a 404.
   * Only an admin sees the ip and browser of someone else's sessions; a maintainer never does (role read fresh).
   */
  async forStaff(viewerId: string, personId: string, q: ActionLogQuery): Promise<ActionLogPage> {
    const [viewer, person] = await Promise.all([
      this.prisma.account.findUnique({ where: { id: viewerId }, select: { role: true } }),
      this.prisma.account.findUnique({ where: { id: personId }, select: { id: true, displayName: true, deletedAt: true } }),
    ]);
    if (!person || person.deletedAt) throw new NotFoundException('Compte introuvable.');
    const log = await this.page(personId, q, false);
    const items = viewer?.role === 'admin' ? log.items : log.items.map((i) => ({ ...i, ip: null, userAgent: null }));
    return { ...log, items, person: { id: person.id, displayName: person.displayName } };
  }

  /** The staff picker: live accounts by name. Never the e-mail (a maintainer does not see one). */
  async people(raw: string | undefined): Promise<ActionLogPeopleResponse> {
    const search = (raw ?? '').trim().slice(0, 80);
    if (search.length < 2) return { items: [] };
    const rows = await this.prisma.account.findMany({
      where: { deletedAt: null, displayName: { contains: search, mode: 'insensitive' } },
      orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
      take: PEOPLE_MAX,
      select: { id: true, displayName: true, profileSlug: true, role: true },
    });
    return { items: rows.map((a) => ({ id: a.id, displayName: a.displayName, slug: a.profileSlug, role: a.role as UserRole })) };
  }

  /** A page for each target that has one: one query per kind (profiles, works, articles; no N+1); the rest are static. */
  private async targetHrefs(rows: { targetType: string | null; targetId: string | null }[], own: boolean) {
    const idsOf = (type: string) => [...new Set(rows.filter((r) => r.targetType === type && r.targetId).map((r) => r.targetId!))];
    const [accountIds, workIds, articleIds] = [idsOf('account'), idsOf('work'), idsOf('article')];
    const [accounts, works, articles] = await Promise.all([
      accountIds.length ? this.prisma.account.findMany({ where: { id: { in: accountIds } }, select: { id: true, profileSlug: true, deletedAt: true } }) : [],
      workIds.length ? this.prisma.work.findMany({ where: { id: { in: workIds } }, select: { id: true, slug: true } }) : [],
      articleIds.length ? this.prisma.article.findMany({ where: { id: { in: articleIds }, status: 'published' }, select: { id: true } }) : [],
    ]);
    const published = new Set(articles.map((a) => a.id)); // a draft, refused or deleted article has no public page
    // An erased profile has no page; the target pages apply their own visibility gates.
    const profile = new Map(accounts.filter((a) => !a.deletedAt).map((a) => [a.id, `/${a.profileSlug}`]));
    const work = new Map(works.map((w) => [w.id, `/oeuvre/${w.slug}`]));
    return (r: { targetType: string | null; targetId: string | null }): string | null => {
      if (!r.targetId) return null;
      switch (r.targetType) {
        case 'account':
          return profile.get(r.targetId) ?? null;
        case 'work':
          return work.get(r.targetId) ?? null;
        case 'illustration':
          return `/illustration/${r.targetId}`;
        case 'contest':
          return `/concours/${r.targetId}`;
        case 'contract':
          return '/contrats';
        case 'article':
          return published.has(r.targetId) ? `/actualites/${r.targetId}` : null;
        case 'sanction':
          return own ? '/sanctions' : null;
        default:
          return null; // comment, review, report: no page of their own
      }
    };
  }
}
