import { Injectable } from '@nestjs/common';
import type { Job } from 'bullmq';
import { NotificationsService } from '../../notifications/notifications.service';
import { PrismaService } from '../../prisma/prisma.service';
import { QueueService } from '../queue.service';
import type { JobProcessor } from '../job-processor';
import { CONTEST_CLOSED_JOB, CONTEST_RESULTS_JOB } from '../../editeur/contest-results-job';
import { ENTRY_AUDIENCE, entryAudience } from '../../contests/contests.service';
import type { ContestResultsFanoutJob, NotificationsFanoutJob, SupportScope } from '@encre-et-plume/shared';
import { GOAL_REACHED_JOB, type GoalReachedJob } from '../../payments/goals';
import { isRecurring } from '../../payments/entitlement';
import { resolveSupportScope } from '../../payments/scope';
import { EmailService } from '../../email/email.service';
import { webOrigin } from '../../payments/payment-provider';
import { BlocksService } from '../../blocks/blocks.service';
import { PUBLIC_CONTENT } from '../../moderation/visibility';

const RESULTS_BATCH = 500;

/**
 * The demonstrable end-to-end processor that proves the worker shares real modules.
 * Reuses NotificationsService.create() — additive, F-5 sync callers are unchanged.
 * Future multi-recipient emitters (MC-9 etc.) enqueue to notifications-fanout instead
 * of calling create() inline.
 *
 * `contest-results` (PE-6) is the one multi-recipient job: it expands into one job per accepted entrant, each with
 * its own idempotency key, so a retry of the expansion never notifies anyone twice.
 */
@Injectable()
export class NotificationsFanoutProcessor implements JobProcessor<NotificationsFanoutJob | ContestResultsFanoutJob> {
  readonly queue = 'notifications-fanout' as const;
  readonly concurrency = 5;

  constructor(
    private readonly notifications: NotificationsService,
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    // F-16: the new-chapter e-mail and its send-time block check. Typed optional for the older specs; Nest still
    // injects them (no @Optional).
    private readonly email?: EmailService,
    private readonly blocks?: BlocksService,
  ) {}

  async process(data: NotificationsFanoutJob | ContestResultsFanoutJob, job: Job): Promise<void> {
    if (job.name === CONTEST_RESULTS_JOB) return this.contestResults(data as ContestResultsFanoutJob);
    if (job.name === CONTEST_CLOSED_JOB) return this.contestClosed(data as ContestResultsFanoutJob);
    if (job.name === 'contest-result') return this.contestResult(data as NotificationsFanoutJob);
    if (job.name === GOAL_REACHED_JOB) return this.goalReached(data as unknown as GoalReachedJob);
    const d = data as NotificationsFanoutJob;
    // F-16: the idempotent e-mail FIRST (keyed per chapter and person), then the in-app row: a retry after a failed
    // enqueue redoes both and the key drops the second e-mail, never a second notice before it.
    if (job.name === 'release' && d.refId) await this.mailNewChapter(d.recipientId, d.refId);
    await this.notifications.create({
      recipientId: d.recipientId,
      type: d.type,
      refId: d.refId,
      sourceUserId: d.sourceUserId,
      message: d.message,
    });
  }

  /**
   * PUB-1/PUB-4 × F-16: one follower's new-chapter e-mail (opt-out « Nouveaux chapitres »). Checked again AT SEND TIME,
   * since the job may run long after the announce: the chapter is still published and its work public (AD-4
   * PUBLIC_CONTENT), and the follower is in no block pair with a current creator (MC-10, through BlocksService).
   */
  private async mailNewChapter(recipientId: string, chapterId: string): Promise<void> {
    const c = await this.prisma.chapter.findFirst({
      where: { id: chapterId, status: 'published', work: PUBLIC_CONTENT },
      select: { number: true, title: true, work: { select: { title: true, slug: true, creators: { where: { retiredAt: null }, select: { accountId: true } } } } },
    });
    if (!c) return;
    for (const { accountId } of c.work.creators) if (await this.blocks?.isBlockedPair(recipientId, accountId)) return;
    await this.email?.sendToAccount(
      'new_chapter',
      recipientId,
      {
        workTitle: c.work.title,
        chapter: c.title ? `Chapitre ${c.number} : ${c.title}` : `Chapitre ${c.number}`,
        url: `${webOrigin()}/lecteur/${c.work.slug}?chapitre=${c.number}`,
      },
      { idempotencyKey: `new-chapter-${chapterId}-${recipientId}` },
    );
  }

  /** One entrant's results notice: skipped when that exact notice already exists (the job may be re-added by a later sweep window). */
  private async contestResult(d: NotificationsFanoutJob): Promise<void> {
    // Rare cross-bucket race (check-then-create, two overlapping sweep buckets): bounded, at worst one duplicate in-app notice.
    const exists = await this.prisma.notification.findFirst({
      where: { recipientId: d.recipientId, type: d.type, refId: d.refId ?? null, message: d.message ?? null },
      select: { id: true },
    });
    if (exists) return;
    await this.notifications.create({ recipientId: d.recipientId, type: d.type, refId: d.refId, message: d.message });
  }

  private async contestResults({ contestId, bucket }: ContestResultsFanoutJob): Promise<void> {
    const c = await this.prisma.contest.findUnique({ where: { id: contestId }, select: { title: true, resultsPublishedAt: true, resultsAnnouncedAt: true } });
    if (!c?.resultsPublishedAt || c.resultsAnnouncedAt) return; // not published (or already announced): nothing to do
    await this.tellEntrants(contestId, `Les résultats de « ${c.title} » sont publiés.`, `contest-results-%-${bucket ?? 'first'}`);
    // Done: the sweep stops re-enqueuing it. A crash before this line just means a re-run, harmless (per-entrant keys).
    await this.prisma.contest.updateMany({ where: { id: contestId, resultsAnnouncedAt: null }, data: { resultsAnnouncedAt: new Date() } });
  }

  /** AD-9: the contest was closed; each accepted entrant is told once (per-entrant keys make a retry harmless). */
  private async contestClosed({ contestId, bucket }: ContestResultsFanoutJob): Promise<void> {
    const c = await this.prisma.contest.findUnique({ where: { id: contestId }, select: { title: true, closedAnnouncedAt: true } });
    if (!c || c.closedAnnouncedAt) return;
    await this.tellEntrants(contestId, `Le concours « ${c.title} » est clôturé : les participations ne changent plus.`, `contest-closed-%-${bucket ?? 'first'}`);
    // Done: the */10 sweep stops re-queuing it. A crash before this line means a re-run, harmless (per-entrant guards).
    await this.prisma.contest.updateMany({ where: { id: contestId, closedAnnouncedAt: null }, data: { closedAnnouncedAt: new Date() } });
  }

  /** MR-2: a goal reached 100 %: the owner, then every current supporter, one idempotent job each (paged). */
  private async goalReached({ goalId, reachedAt }: GoalReachedJob): Promise<void> {
    const g = await this.prisma.fundingGoal.findUnique({ where: { id: goalId }, select: { title: true, workId: true, accountId: true, reachedAt: true } });
    if (!g || g.reachedAt?.toISOString() !== reachedAt) return; // deleted, or re-armed by a new target since
    const scope: SupportScope = g.workId ? 'project' : 'profile';
    const scopeId = (g.workId ?? g.accountId)!;
    const target = await resolveSupportScope(this.prisma, scope, scopeId);
    if (!target?.ownerId) return;
    const key = `goal-reached-${goalId}-${Date.parse(reachedAt)}`;
    const notice = (recipientId: string, message: string) =>
      this.queues.enqueue('notifications-fanout', 'goal-reached-notice', { recipientId, type: 'support', refId: scopeId, message }, { idempotencyKey: `${key}-${recipientId}` });
    await notice(target.ownerId, scope === 'project' ? `Objectif atteint pour « ${target.title} » : « ${g.title} ».` : `Objectif atteint : « ${g.title} ».`);
    const toFans = scope === 'project' ? `« ${target.title} » a atteint son objectif « ${g.title} » grâce à vos soutiens.` : `${target.title} a atteint son objectif « ${g.title} » grâce à vos soutiens.`;
    for (let cursor: string | undefined; ; ) {
      const batch = await this.prisma.subscription.findMany({
        where: { scope, scopeId, ...isRecurring(), supporter: { deletedAt: null } },
        orderBy: { id: 'asc' }, take: RESULTS_BATCH, select: { id: true, supporterId: true },
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      for (const s of batch) if (s.supporterId !== target.ownerId) await notice(s.supporterId, toFans);
      if (batch.length < RESULTS_BATCH) break;
      cursor = batch[batch.length - 1].id;
    }
  }

  /**
   * One `contest-result` job per accepted entrant, in batches; `%` in the key is the entry id. The kept entry of an
   * erased participant (owner 2026-12-15) is announced to its work's live co-authors instead, `%` = entry id and
   * co-author. Each person is told once per run (in entry order, so a retry builds the same keys); `contestResult`
   * also drops a notice already delivered.
   */
  private async tellEntrants(contestId: string, message: string, key: string): Promise<void> {
    const told = new Set<string>();
    for (let cursor: string | undefined; ; ) {
      const batch = await this.prisma.contestEntry.findMany({
        where: { contestId, accepted: true },
        orderBy: { id: 'asc' }, take: RESULTS_BATCH, select: { id: true, ...ENTRY_AUDIENCE },
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      for (const e of batch) {
        for (const r of entryAudience(e)) {
          if (told.has(r)) continue;
          told.add(r);
          const k = key.replace('%', r === e.participantId ? e.id : `${e.id}-${r}`);
          await this.queues.enqueue('notifications-fanout', 'contest-result', { recipientId: r, type: 'contest', refId: contestId, message }, { idempotencyKey: k });
        }
      }
      if (batch.length < RESULTS_BATCH) break;
      cursor = batch[batch.length - 1].id;
    }
  }
}
