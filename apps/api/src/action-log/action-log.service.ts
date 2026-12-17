import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  ACTION_LOG_MAX_LIMIT,
  ACTION_TARGET_LABEL,
  ACTION_TYPES,
  ACTION_TYPE_LABEL,
  type ActionLogStaffPage,
  ACTION_LOG_PAGE_SIZE,
  type ActionLogPage,
  type ActionLogPeopleResponse,
  type ActionLogQuery,
  type ActionType,
  type UserActionLogItem,
  type UserRole,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { dateRange, oneOf, pageArgs, type AdminListQuery, type AdminListSpec } from '../admin-list/admin-list';
import { viewingAs } from '../observability/request-context';

const USER_AGENT_MAX = 300;

/** AD-1: the per-person log list (« Journal d'activité » of one person). */
export const ACTION_LOG_STAFF_SPEC = {
  sorts: ['createdAt', 'action'],
  defaultSort: 'createdAt',
  defaultDir: 'desc',
  filters: ['action', 'createdFrom', 'createdTo'],
} as const satisfies AdminListSpec<string, string>;
export type ActionLogStaffQuery = AdminListQuery<(typeof ACTION_LOG_STAFF_SPEC.sorts)[number], (typeof ACTION_LOG_STAFF_SPEC.filters)[number]>;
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
   * when the row is not written; the caller then serves nothing. `db`: a transaction client, so the entry commits
   * or rolls back with the decision it records (Task 35 house name decisions).
   */
  async recordOrFail(e: ActionLogEntry, db: Pick<Prisma.TransactionClient, 'userActionLog'> = this.prisma): Promise<void> {
    // Task 25: an admin viewing the site as someone did the logged read (oversight, an export...), not that person.
    const va = viewingAs();
    if (va && e.actorId === va.targetId) e = { ...e, actorId: va.adminId, metadata: { ...e.metadata, viewAs: va.targetId } };
    await db.userActionLog.create({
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
   * The per-person list scope. An unknown or erased account (its rows lost their actor) is a 404.
   * Only an admin sees the ip and browser of someone else's sessions; a maintainer never does (role read fresh):
   * the export applies the same redaction.
   */
  private async staffScope(viewerId: string, personId: string, q: ActionLogStaffQuery) {
    const action = oneOf(q.filters.action, ACTION_TYPES, 'action');
    const created = dateRange(q.filters, 'created');
    const [viewer, person] = await Promise.all([
      this.prisma.account.findUnique({ where: { id: viewerId }, select: { role: true } }),
      this.prisma.account.findUnique({ where: { id: personId }, select: { id: true, displayName: true, deletedAt: true } }),
    ]);
    if (!person || person.deletedAt) throw new NotFoundException('Compte introuvable.');
    // The search matches what the screen shows: the French action label.
    const needle = q.q?.toLowerCase();
    const named = needle ? ACTION_TYPES.filter((t) => ACTION_TYPE_LABEL[t].toLowerCase().includes(needle)) : undefined;
    const where: Prisma.UserActionLogWhereInput = {
      actorId: personId,
      ...(action || named ? { action: { in: action ? action.filter((t) => !named || named.includes(t)) : named } } : {}),
      ...(created ? { createdAt: created } : {}),
      ...(q.ids ? { id: { in: q.ids } } : {}),
    };
    return { where, redact: viewer?.role !== 'admin', person: { id: person.id, displayName: person.displayName } };
  }

  private readonly staffOrder = (q: ActionLogStaffQuery): Prisma.UserActionLogOrderByWithRelationInput[] => [{ [q.sort]: q.dir }, { id: 'desc' }];

  /** GET /admin/users/:id/action-log */
  async staffList(viewerId: string, personId: string, q: ActionLogStaffQuery): Promise<ActionLogStaffPage> {
    const { where, redact, person } = await this.staffScope(viewerId, personId, q);
    const [rows, total] = await Promise.all([
      this.prisma.userActionLog.findMany({ where, orderBy: this.staffOrder(q), ...pageArgs(q) }),
      this.prisma.userActionLog.count({ where }),
    ]);
    const hrefs = await this.targetHrefs(rows, false);
    const items = rows.map(
      (r): UserActionLogItem => ({
        id: r.id,
        action: r.action as ActionType,
        targetType: r.targetType,
        targetId: r.targetId,
        targetHref: hrefs(r),
        metadata: (r.metadata as Record<string, unknown> | null) ?? null,
        ip: redact ? null : r.ip,
        userAgent: redact ? null : r.userAgent,
        createdAt: r.createdAt.toISOString(),
      }),
    );
    return { items, page: q.page, size: q.size, total, person };
  }

  /** The CSV of the same list: the same scope, the same redaction (a maintainer's ip and browser cells are empty). */
  async staffExport(viewerId: string, personId: string, q: ActionLogStaffQuery) {
    const { where, redact } = await this.staffScope(viewerId, personId, q);
    return {
      total: await this.prisma.userActionLog.count({ where }),
      fetchChunk: async (skip: number, take: number): Promise<(string | Date | null)[][]> => {
        const rows = await this.prisma.userActionLog.findMany({ where, orderBy: this.staffOrder(q), skip, take });
        return rows.map((r) => [
          r.createdAt,
          ACTION_TYPE_LABEL[r.action as ActionType] ?? r.action,
          r.targetType ? (ACTION_TARGET_LABEL[r.targetType] ?? r.targetType) : null,
          r.targetId,
          redact ? null : r.ip,
          redact ? null : r.userAgent,
        ]);
      },
    };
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

  /**
   * A page for each target that has one, and only one that opens (an unpublished work, a banned or erased profile, a
   * draft contest 404): one query per kind (no N+1); the rest are static. The staff view opens every contest on the
   * panel's own contest page.
   */
  private async targetHrefs(rows: { targetType: string | null; targetId: string | null }[], own: boolean) {
    const idsOf = (type: string) => [...new Set(rows.filter((r) => r.targetType === type && r.targetId).map((r) => r.targetId!))];
    const [accountIds, workIds, articleIds, contestIds] = [idsOf('account'), idsOf('work'), idsOf('article'), own ? idsOf('contest') : []];
    const [accounts, works, articles, contests] = await Promise.all([
      accountIds.length ? this.prisma.account.findMany({ where: { id: { in: accountIds } }, select: { id: true, profileSlug: true, deletedAt: true, bannedAt: true } }) : [],
      workIds.length ? this.prisma.work.findMany({ where: { id: { in: workIds }, publishedAt: { not: null } }, select: { id: true, slug: true } }) : [],
      articleIds.length ? this.prisma.article.findMany({ where: { id: { in: articleIds }, status: 'published' }, select: { id: true } }) : [],
      contestIds.length ? this.prisma.contest.findMany({ where: { id: { in: contestIds }, publishedAt: { not: null } }, select: { id: true } }) : [],
    ]);
    const published = new Set(articles.map((a) => a.id)); // a draft, refused or deleted article has no public page
    const publicContest = new Set(contests.map((c) => c.id));
    // An erased or banned profile has no page; the other target pages apply their own visibility gates.
    const profile = new Map(accounts.filter((a) => !a.deletedAt && !a.bannedAt).map((a) => [a.id, `/${a.profileSlug}`]));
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
          if (!own) return `/admin/concours/${r.targetId}`;
          return publicContest.has(r.targetId) ? `/concours/${r.targetId}` : null;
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
