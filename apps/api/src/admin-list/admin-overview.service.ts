import { Injectable } from '@nestjs/common';
import { QUEUE_NAMES, type AdminOverview } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { ReportsAdminService } from '../reports/reports-admin.service';
import { SupportAdminService } from '../support/support-admin.service';
import { SanctionsService } from '../accounts/sanctions.service';
import { ContestJudgingService } from '../editeur/contest-judging.service';
import { EditorAccountsAdminService } from '../editeur/editor-accounts-admin.service';
import { AdminFinanceService } from '../payments/admin-finance.service';

/** The admin home: one count per queue waiting for staff, reusing the services behind each section's badge. */
@Injectable()
export class AdminOverviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    private readonly reports: ReportsAdminService,
    private readonly support: SupportAdminService,
    private readonly sanctions: SanctionsService,
    private readonly contests: ContestJudgingService,
    private readonly editors: EditorAccountsAdminService,
    private readonly finance: AdminFinanceService,
  ) {}

  async overview(actorId: string): Promise<AdminOverview> {
    const acc = await this.prisma.account.findUnique({ where: { id: actorId }, select: { role: true } });
    const isAdmin = acc?.role === 'admin';
    const [reports, ticketsOpen, appealsPending, contests, articlesPending, editors, failedJobs, finance] = await Promise.all([
      this.reports.counts(),
      this.support.activeCount(),
      this.sanctions.pendingAppealCount(actorId),
      this.contests.adminCounts(),
      this.prisma.article.count({ where: { status: 'pending_review' } }),
      isAdmin ? this.editors.counts() : null,
      isAdmin ? this.failedJobs() : null,
      isAdmin ? this.finance.counts() : null,
    ]);
    return {
      reportsToHandle: reports.a_traiter,
      ticketsOpen,
      appealsPending,
      contestsPending: contests.pending,
      articlesPending,
      editorsPending: editors?.pending ?? null,
      failedJobs,
      refundRequests: finance?.refundRequests ?? null,
      disputes: finance?.disputes ?? null,
    };
  }

  private async failedJobs(): Promise<number> {
    const counts = await Promise.all(QUEUE_NAMES.map((n) => this.queue.getCounts(n)));
    return counts.reduce((n, c) => n + (c.failed ?? 0), 0);
  }
}
