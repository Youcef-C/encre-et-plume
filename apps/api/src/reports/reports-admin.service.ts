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
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';

const PAGE_SIZE = 20;

/**
 * AD-2: the staff queue on top of Report. Every decision is one transaction: a conditional status
 * update (a stale second click gets a 409) plus an append-only ReportAction row (who, what, when).
 * ponytail: hide/remove/ban side effects belong to AD-4/AD-5/AD-6; until they exist the actions here
 * are triage only (claim, dismiss, resolve with a note).
 */
@Injectable()
export class ReportsAdminService {
  constructor(private readonly prisma: PrismaService) {}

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
    return {
      ...toItem(r),
      targetId: r.targetId,
      targetPath: r.targetPath,
      details: r.details,
      reporterName: r.reporter?.displayName ?? null,
      resolvedByName: r.resolvedBy?.displayName ?? null,
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
      resolutionNote: r.resolutionNote,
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
    if (dto.action === 'resolve' && !note) throw new BadRequestException('Une note est requise pour clore avec une action.');
    const terminal = dto.action !== 'claim';
    const { count } = await this.prisma.$transaction(async (tx) => {
      const res = await tx.report.updateMany({
        where: { id, status: terminal ? { in: ['queued', 'reviewing'] } : 'queued' },
        data: terminal
          ? {
              status: dto.action === 'dismiss' ? 'dismissed' : 'resolved',
              resolvedById: actorId,
              resolvedAt: new Date(),
              resolutionAction: dto.action,
              resolutionNote: note,
            }
          : { status: 'reviewing' },
      });
      if (res.count) await tx.reportAction.create({ data: { reportId: id, actorId, action: dto.action, note } });
      return res;
    });
    if (!count) {
      const exists = await this.prisma.report.findUnique({ where: { id }, select: { id: true } });
      if (!exists) throw new NotFoundException('Signalement introuvable.');
      throw new ConflictException('Ce signalement a déjà été pris en charge ou clos.');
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
