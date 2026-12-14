import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { CreateReportRequest, CreateReportResponse } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';

/**
 * PUB-6 « Signaler ». One report model for every reportable target; AD-2 builds the moderation queue
 * on top of it. A repeat report of a target the reporter already has open returns that report.
 */
@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(reporterId: string, dto: CreateReportRequest): Promise<CreateReportResponse> {
    const { targetType, targetId } = dto;
    if (targetType === 'profile' && targetId === reporterId) {
      throw new BadRequestException('Vous ne pouvez pas signaler votre propre profil.');
    }
    if (!(await this.targetExists(targetType, targetId))) {
      throw new NotFoundException('Ce contenu est introuvable.');
    }

    const findOpen = () =>
      this.prisma.report.findFirst({
        where: { reporterId, targetType, targetId, status: { in: ['queued', 'reviewing'] } },
        select: { id: true, status: true },
      });
    const open = await findOpen();
    if (open) return { reportId: open.id, status: open.status };

    try {
      const row = await this.prisma.report.create({
        data: { targetType, targetId, reporterId, reason: dto.reason, details: dto.details?.trim() || null },
        select: { id: true, status: true },
      });
      return { reportId: row.id, status: row.status };
    } catch (e) {
      // A double submit lost the race on the partial unique index: return the winner.
      if ((e as { code?: string }).code !== 'P2002') throw e;
      const winner = await findOpen();
      if (!winner) throw e;
      return { reportId: winner.id, status: winner.status };
    }
  }

  private async targetExists(type: CreateReportRequest['targetType'], id: string): Promise<boolean> {
    const select = { id: true };
    switch (type) {
      case 'work':
        return !!(await this.prisma.work.findFirst({ where: { id, publishedAt: { not: null } }, select }));
      case 'illustration':
        return !!(await this.prisma.illustration.findFirst({ where: { id, publishedAt: { not: null } }, select }));
      case 'profile':
        return !!(await this.prisma.account.findFirst({ where: { id, deletedAt: null }, select }));
      default:
        // ponytail: comments (PUB-2) have no model yet, so nothing can be reported; PUB-2 adds its lookup here.
        return false;
    }
  }
}
