import { Injectable } from '@nestjs/common';
import type { RedactionOverview } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';
import { REPORTS_TO_HANDLE } from '../reports/reports-admin.service';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** PE-7: four counts on indexed columns, no list (nothing to paginate), nothing personal. */
@Injectable()
export class RedactionService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(now = new Date()): Promise<RedactionOverview> {
    const [reportsQueued, worksPublic, worksNewThisWeek, worksRevoked] = await Promise.all([
      this.prisma.report.count({ where: REPORTS_TO_HANDLE }), // the console badge's « à traiter », not « en cours »
      this.prisma.work.count({ where: PUBLIC_CONTENT }),
      this.prisma.work.count({ where: { ...PUBLIC_CONTENT, publishedAt: { gte: new Date(now.getTime() - WEEK_MS) } } }),
      this.prisma.work.count({ where: { publishedAt: { not: null }, moderationStatus: { not: 'visible' } } }),
    ]);
    return { reportsQueued, worksPublic, worksNewThisWeek, worksRevoked };
  }
}
