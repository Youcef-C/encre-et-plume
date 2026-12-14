import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  ADMIN_REPORT_FILTER_STATUSES,
  type AdminReportCounts,
  type AdminReportDetail,
  type AdminReportFilter,
  type AdminReportItem,
  type AdminReportsResponse,
  type ReportActionRequest,
  type ReportAction,
  type ModerationAction,
  type ModerationStatus,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { applyModeration, type ModerationKind } from '../moderation/moderation';

const PAGE_SIZE = 20;

/**
 * AD-2: the staff queue on top of Report. Every decision is one transaction: a conditional status
 * update (a stale second click gets a 409) plus an append-only ReportAction row (who, what, when).
 * AD-5 adds hide / remove / restore on comment and review targets: the content change (and its
 * ModerationAction audit row) shares the transaction with the report decision. Ban side effects stay with AD-6.
 */
const CONTENT_ACTION: Partial<Record<ReportAction, ModerationAction>> = { hide: 'hide', remove: 'delete', restore: 'unhide' };
const moderableKind = (t: string): ModerationKind | null => (t === 'comment' || t === 'review' ? t : null);

@Injectable()
export class ReportsAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async list(filter: AdminReportFilter, page: number): Promise<AdminReportsResponse> {
    const where = { status: { in: ADMIN_REPORT_FILTER_STATUSES[filter] } };
    const [rows, total] = await Promise.all([
      this.prisma.report.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
      }),
      this.prisma.report.count({ where }),
    ]);
    return { items: rows.map(toItem), total, page, pageSize: PAGE_SIZE };
  }

  async counts(): Promise<AdminReportCounts> {
    const groups = await this.prisma.report.groupBy({ by: ['status'], _count: { _all: true } });
    const n = (s: string) => groups.find((g) => g.status === s)?._count._all ?? 0;
    return { a_traiter: n('queued'), en_cours: n('reviewing'), resolu: n('resolved') + n('dismissed') };
  }

  async detail(id: string): Promise<AdminReportDetail> {
    const r = await this.prisma.report.findUnique({
      where: { id },
      include: {
        reporter: { select: { displayName: true } },
        resolvedBy: { select: { displayName: true } },
        actions: { orderBy: { createdAt: 'asc' }, include: { actor: { select: { displayName: true } } } },
      },
    });
    if (!r) throw new NotFoundException('Signalement introuvable.');
    const kind = moderableKind(r.targetType);
    const find = { where: { id: r.targetId }, select: { status: true } };
    const target = kind === 'comment' ? await this.prisma.comment.findUnique(find) : kind === 'review' ? await this.prisma.review.findUnique(find) : null;
    return {
      ...toItem(r),
      targetId: r.targetId,
      targetPath: r.targetPath,
      details: r.details,
      reporterName: r.reporter?.displayName ?? null,
      resolvedByName: r.resolvedBy?.displayName ?? null,
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
      resolutionNote: r.resolutionNote,
      targetStatus: (target?.status as ModerationStatus | undefined) ?? null,
      history: r.actions.map((a) => ({
        id: a.id,
        action: a.action as ReportAction,
        note: a.note,
        actorName: a.actor?.displayName ?? null,
        createdAt: a.createdAt.toISOString(),
      })),
    };
  }

  async act(id: string, actorId: string, dto: ReportActionRequest): Promise<AdminReportDetail> {
    const note = dto.note?.trim() || null;
    const content = CONTENT_ACTION[dto.action];
    if ((dto.action === 'resolve' || dto.action === 'hide' || dto.action === 'remove') && !note) {
      throw new BadRequestException('Une note est requise pour clore avec une action.');
    }
    let kind: ModerationKind | null = null;
    let targetId = '';
    if (content) {
      const r = await this.prisma.report.findUnique({ where: { id }, select: { targetType: true, targetId: true } });
      if (!r) throw new NotFoundException('Signalement introuvable.');
      kind = moderableKind(r.targetType);
      if (!kind) throw new BadRequestException('Cette action ne concerne que les commentaires et les avis.');
      targetId = r.targetId;
    }
    const closes = dto.action !== 'claim' && dto.action !== 'restore';
    const { count } = await this.prisma.$transaction(async (tx) => {
      // restore leaves the report as it is (it may be long closed); every other action is a conditional status update.
      const res =
        dto.action === 'restore'
          ? { count: 1 }
          : await tx.report.updateMany({
              where: { id, status: closes ? { in: ['queued', 'reviewing'] } : 'queued' },
              data: closes
                ? {
                    status: dto.action === 'dismiss' ? 'dismissed' : 'resolved',
                    resolvedById: actorId,
                    resolvedAt: new Date(),
                    resolutionAction: dto.action,
                    resolutionNote: note,
                  }
                : { status: 'reviewing' },
            });
      if (res.count) {
        if (content && kind) await applyModeration(tx, kind, targetId, content, actorId, id);
        await tx.reportAction.create({ data: { reportId: id, actorId, action: dto.action, note } });
      }
      return res;
    });
    if (!count) {
      const exists = await this.prisma.report.findUnique({ where: { id }, select: { id: true } });
      if (!exists) throw new NotFoundException('Signalement introuvable.');
      throw new ConflictException('Ce signalement a déjà été pris en charge ou clos.');
    }
    if (kind === 'review') {
      // Same as PATCH /reviews: the work page caches the review count and the average for 60 s (fail-open in del).
      const r = await this.prisma.review.findUnique({ where: { id: targetId }, select: { work: { select: { slug: true } } } });
      if (r) await this.redis.del(`work:${r.work.slug}`);
    }
    return this.detail(id);
  }
}

function toItem(r: {
  id: string;
  targetType: AdminReportItem['targetType'];
  targetTitle: string | null;
  targetOwnerName: string | null;
  reason: AdminReportItem['reason'];
  status: AdminReportItem['status'];
  createdAt: Date;
}): AdminReportItem {
  return {
    id: r.id,
    targetType: r.targetType,
    targetTitle: r.targetTitle,
    targetOwnerName: r.targetOwnerName,
    reason: r.reason,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
  };
}
