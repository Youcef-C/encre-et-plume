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

    const open = await this.prisma.report.findFirst({
      where: { reporterId, targetType, targetId, status: { in: ['queued', 'reviewing'] } },
      select: { id: true },
    });
    if (open) return { reportId: open.id, status: 'queued' };

    const row = await this.prisma.report.create({
      data: { targetType, targetId, reporterId, reason: dto.reason, details: dto.details?.trim() || null },
      select: { id: true },
    });
    return { reportId: row.id, status: 'queued' };
  }

  private async targetExists(type: CreateReportRequest['targetType'], id: string): Promise<boolean> {
    const select = { id: true };
    switch (type) {
      case 'work':
        return !!(await this.prisma.work.findUnique({ where: { id }, select }));
      case 'illustration':
        return !!(await this.prisma.illustration.findUnique({ where: { id }, select }));
      case 'profile':
        return !!(await this.prisma.account.findFirst({ where: { id, deletedAt: null }, select }));
      default:
        // ponytail: comments (PUB-2) have no model yet, so nothing can be reported; PUB-2 adds its lookup here.
        return false;
    }
  }
}
