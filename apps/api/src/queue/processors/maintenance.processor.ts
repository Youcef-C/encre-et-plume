import { Injectable, Logger, Optional } from '@nestjs/common';
import type { Job } from 'bullmq';
import type { JobProcessor } from '../job-processor';
import { PrismaService } from '../../prisma/prisma.service';
import { PrivacyService } from '../../privacy/privacy.service';
import { MediaService } from '../../media/media.service';
import { EVENT_RETENTION_DAYS, MESSAGE_OVERSIGHT_LOG_RETENTION_MONTHS } from '@encre-et-plume/shared';
import { SWEEP_PAGE, afterCursor, sweepPaged } from '../../maintenance/sweep';
import { COMPACTION_IDLE_MS, compactDocument } from '../../projects/scenario-compaction';
import { CHAPTER_RELEASE_JOB, CHAPTER_RELEASE_SWEEP_JOB, releaseChapter, releaseDueChapters, unholdChapters, type ChapterReleaseJob } from '../../projects/chapter-release';
import { FollowsService } from '../../follows/follows.service';
import { BlocksService } from '../../blocks/blocks.service';
import { QueueService } from '../queue.service';
import { EmailService } from '../../email/email.service';
import { purgeAnonymousTickets, resendPendingReplies } from '../../support/support-sweeps';
import { purgeDeletedProjects } from '../../projects/project-purge';
import { purgeExpiredProjectJobs, purgeOrphanJobMedia } from '../../projects/project-jobs.service';
import { RedisService } from '../../redis/redis.service';
import { reconcileBanFlags } from '../../accounts/ban';
import { CONTEST_CLOSED_JOB, CONTEST_RESULTS_JOB, contestResultsJobId } from '../../editeur/contest-results-job';
import { publishDueArticles } from '../../news/articles-admin.service';
import { reconcileSuspensionFlags } from '../../accounts/sanction';
import { ACTIVITY_DIGEST_JOB, sendActivityDigestPage, type ActivityDigestJob } from '../../notifications/activity-digest';
import { ActionLogService } from '../../action-log/action-log.service';
import { VIEW_AS_END_JOB, closeViewAsSession, type ViewAsEndJob } from '../../auth/view-as.service';

const DAY_MS = 24 * 60 * 60 * 1000;

// ponytail: the cutoffs are constants, not settings. If an operator ever needs to change one
// without a deploy, that is when they move to config — not before.
const NOTIF_RETENTION_D = 90;
const SCENARIO_RETENTION_D = 30;
// F-23: the Event table's rolling window. Shared with the privacy policy — changing one without
// the other makes the policy a lie.
const EVENT_RETENTION_D = EVENT_RETENTION_DAYS;

/** CS-21 — the second job name on this queue (see `process`). */
export const COMPACTION_JOB = 'scenario-compaction';
/** PE-6 — every 10 minutes: re-queue contest results that were published but never announced. */
export const CONTEST_RESULTS_SWEEP_JOB = 'contest-results-sweep';
/** AD-14 — every 10 minutes: send again the staff replies whose e-mail was never queued. */
export const SUPPORT_REPLY_SWEEP_JOB = 'support-reply-sweep';
const SWEEP_BUCKET_MS = 10 * 60_000;

/** One sweep = a name and something that deletes garbage and says how much. Not a framework. */
type Sweep = { name: string; run: () => Promise<number> };

/**
 * F-25: the nightly garbage collector. Every table that only ever grows gets one sweep here.
 * A sweep failing is logged and the rest still run; the job then fails so F-8's dead-letter sees it.
 */
@Injectable()
export class MaintenanceProcessor implements JobProcessor<Record<string, unknown>> {
  readonly queue = 'maintenance' as const;
  readonly concurrency = 1;
  private readonly logger = new Logger(MaintenanceProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly privacy: PrivacyService,
    private readonly media: MediaService,
    private readonly queueService: QueueService,
    private readonly follows: FollowsService,
    private readonly blocks: BlocksService,
    @Optional() private readonly redis?: RedisService, // AD-6: the ban-flag reconciliation (absent in unit specs that predate it)
    @Optional() private readonly email?: EmailService, // AD-14: pending support replies
    @Optional() private readonly actionLog?: ActionLogService, // Task 25: the « Voir en tant que » end row
  ) {}

  /** PE-6: results published (and the fan-out had time to run) but never announced: queue the fan-out again. */
  private async reannounceContestResults(): Promise<number> {
    const due = await this.prisma.contest.findMany({
      where: { resultsPublishedAt: { lt: new Date(Date.now() - 10 * 60_000) }, resultsAnnouncedAt: null },
      select: { id: true }, take: SWEEP_PAGE, orderBy: { id: 'asc' },
    });
    // A time-bucketed job id: a job that exhausted its attempts stays in BullMQ's failed set under its id, and
    // re-adding that same id would be a silent no-op. Each sweep window gets a fresh id; per-entrant guards make a re-run harmless.
    const bucket = Math.floor(Date.now() / SWEEP_BUCKET_MS);
    for (const c of due) await this.queueService.enqueue('notifications-fanout', CONTEST_RESULTS_JOB, { contestId: c.id, bucket }, { idempotencyKey: contestResultsJobId(c.id, bucket) });
    return due.length;
  }

  /** AD-9: a published contest whose deadline passed (it closed by itself, or an explicit close whose fan-out was lost) and was never announced. */
  private async reannounceContestClosures(): Promise<number> {
    const due = await this.prisma.contest.findMany({
      where: { publishedAt: { not: null }, endsAt: { lt: new Date(Date.now() - 10 * 60_000) }, closedAnnouncedAt: null },
      select: { id: true }, take: SWEEP_PAGE, orderBy: { id: 'asc' },
    });
    const bucket = Math.floor(Date.now() / SWEEP_BUCKET_MS);
    for (const c of due) await this.queueService.enqueue('notifications-fanout', CONTEST_CLOSED_JOB, { contestId: c.id, bucket }, { idempotencyKey: `${CONTEST_CLOSED_JOB}-${c.id}-${bucket}` });
    return due.length;
  }

  /**
   * CS-11: re-check the releases held for rights consents, resuming where the previous run stopped (the cursor lives
   * in Redis so any instance picks it up; without Redis every run starts over, still bounded).
   */
  private async unholdHeldReleases(): Promise<void> {
    const key = 'cs11:unhold-cursor';
    const after = this.redis ? await this.redis.get(key).catch(() => null) : null;
    const { cursor } = await unholdChapters(this.prisma, after);
    if (!this.redis) return;
    await (cursor ? this.redis.set(key, cursor, 'EX', 24 * 3600) : this.redis.del(key)).catch(() => undefined);
  }

  private audience() {
    return { followerIds: this.follows.followerIds.bind(this.follows), blockedPairIds: this.blocks.blockedPairIds.bind(this.blocks) };
  }

  async process(data: Record<string, unknown>, job: Job): Promise<void> {
    // D-3 — two jobs, one queue: the nightly `gc` sweep and CS-21's 10-minute `scenario-compaction`.
    // ponytail: a name branch beats a second queue + processor + registration. If the nightly GC ever
    // delays compaction noticeably, this graduates to its own queue.
    if (job?.name === COMPACTION_JOB) return this.compactAbandonedScenarios();
    if (job?.name === VIEW_AS_END_JOB) {
      // Task 25: same loud wiring check: a lost end row must fail the job, never be skipped.
      if (!this.redis || !this.actionLog) throw new Error('view-as-end: RedisService or ActionLogService is not wired into MaintenanceProcessor');
      await closeViewAsSession({ prisma: this.prisma, redis: this.redis, actionLog: this.actionLog }, data as unknown as ViewAsEndJob);
      return;
    }
    if (job?.name === SUPPORT_REPLY_SWEEP_JOB) {
      // Optional only because older unit specs build the processor without it: a wiring gap must fail the job loudly, never skip it.
      if (!this.email) throw new Error('support-reply-sweep: EmailService is not wired into MaintenanceProcessor');
      await resendPendingReplies(this.prisma, this.email);
      return;
    }
    if (job?.name === ACTIVITY_DIGEST_JOB) {
      // F-16: one page of the weekly digest (a full page queues the next). Same loud wiring check as above.
      if (!this.email || !this.redis) throw new Error('activity-digest: EmailService is not wired into MaintenanceProcessor (or Redis)');
      await sendActivityDigestPage(this.prisma, this.email, this.queueService, this.redis, data as ActivityDigestJob);
      return;
    }
    if (job?.name === CONTEST_RESULTS_SWEEP_JOB) {
      await this.reannounceContestResults();
      await this.reannounceContestClosures();
      await publishDueArticles(this.prisma); // AD-8: scheduled articles whose date has come
      await this.unholdHeldReleases(); // CS-11: held releases whose agreement is now complete
      return;
    }
    // Studio 5F — a scheduled chapter's release (delayed job). Same ponytail: graduates to its own queue
    // if the nightly GC (concurrency 1) ever delays a release noticeably.
    if (job?.name === CHAPTER_RELEASE_JOB) {
      await releaseChapter(this.prisma, this.queueService, this.audience(), data as unknown as ChapterReleaseJob);
      return;
    }

    if (job?.name === CHAPTER_RELEASE_SWEEP_JOB) {
      await releaseDueChapters(this.prisma, this.queueService, this.audience());
      return;
    }

    const sweeps: Sweep[] = [
      { name: 'auth-tokens', run: () => this.sweepAuthTokens() },
      // Both of these already existed; F-25 wires them to the cron and bounds them.
      { name: 'data-exports', run: () => this.privacy.purgeExpiredExports() },
      { name: 'media-orphans', run: () => this.media.cleanupOrphans() },
      { name: 'notifications', run: () => this.sweepNotifications() },
      { name: 'scenario-updates', run: () => this.sweepScenarioUpdates() },
      { name: 'events', run: () => this.sweepEvents() }, // F-23
      { name: 'action-log-client', run: () => this.sweepActionLogClient() }, // AD-10 retention
      { name: 'message-oversight-reads', run: () => this.purgeOversightReads() }, // AD-11 retention
      { name: 'deleted-projects', run: () => purgeDeletedProjects(this.prisma, this.media) }, // CS-16
      { name: 'project-jobs', run: () => purgeExpiredProjectJobs(this.prisma, this.media) }, // CS-9 5F exports past their TTL
      { name: 'project-job-orphans', run: () => purgeOrphanJobMedia(this.prisma, this.media) }, // CS-9: files no job holds
      { name: 'support-anonymous', run: () => purgeAnonymousTickets(this.prisma) }, // AD-14 retention
      // AD-6: re-set `banned:` for every banned account, drop orphan flags (Redis eviction, DB restores, a failed commit).
      ...(this.redis ? [{ name: 'ban-flags', run: () => reconcileBanFlags(this.prisma, this.redis!) }] : []),
      // AD-13: same for the suspension flags (they also expire by themselves at the end date).
      ...(this.redis ? [{ name: 'suspension-flags', run: () => reconcileSuspensionFlags(this.prisma, this.redis!) }] : []),
    ];

    const failed: string[] = [];
    for (const sweep of sweeps) {
      const started = Date.now();
      try {
        const swept = await sweep.run();
        this.logger.log(`gc ${sweep.name}: swept=${swept} in ${Date.now() - started}ms`);
      } catch (err: unknown) {
        failed.push(sweep.name);
        this.logger.error(`gc ${sweep.name} failed: ${(err as Error).message}`);
      }
    }

    if (failed.length > 0) throw new Error(`gc sweeps failed: ${failed.join(', ')}`);
  }

  /**
   * CS-21 B2 — the safety net: compaction must not depend on a browser being open. A tab that crashed
   * mid-session leaves an append-only `ScenarioUpdate` log nobody will ever fold in. Pick the documents
   * whose oldest pending row is older than COMPACTION_IDLE_MS and compact each one.
   *
   * D-4: `contentJson` is left alone — there is no server-side ydoc→projection materializer, and the
   * projection is a read model the next client autosave refreshes. Bounding the log is this job's work.
   *   The blast radius of that skew, named so the next reader does not have to find it: `contentJson`
   *   feeds `deriveCases()` → `EditorDocumentResponse.cases[]` (`scenario-documents.service.ts`), the
   *   story-shaped artifact. After a job-only compaction `ydocState` is current and `cases[]` can be one
   *   editing session behind, until any client autosaves. Harmless while `cases[]` is only ever read
   *   ALONGSIDE the ydoc the editor hydrates from — it becomes a real bug the day something consumes
   *   `cases[]` on its own (a PUB-1 export, a server-side render). Fix then is a projection built here.
   * D-6: age only, no count threshold — the age rule catches a hot document ten minutes later anyway,
   * and it rides the `createdAt` index F-25 already added.
   */
  private async compactAbandonedScenarios(): Promise<void> {
    const cutoff = new Date(Date.now() - COMPACTION_IDLE_MS);
    const stale = await this.prisma.scenarioUpdate.findMany({
      where: { createdAt: { lt: cutoff } },
      distinct: ['documentId'],
      select: { documentId: true },
      take: SWEEP_PAGE,
      orderBy: { id: 'asc' },
    });

    const failed: string[] = [];
    let compacted = 0;
    for (const { documentId } of stale) {
      try {
        compacted += (await compactDocument(this.prisma, documentId)).compacted;
      } catch (err: unknown) {
        failed.push(documentId);
        this.logger.error(`scenario-compaction ${documentId} failed: ${(err as Error).message}`);
      }
    }
    this.logger.log(`scenario-compaction: documents=${stale.length} compacted=${compacted}`);

    if (failed.length > 0) throw new Error(`scenario-compaction failed: ${failed.join(', ')}`);
  }

  /** B4 — expired tokens, consumed or not: past `expiresAt` they are equally garbage. */
  private async sweepAuthTokens(): Promise<number> {
    // One `now` for all three tables, so they are swept against the same cutoff.
    const now = new Date();
    const page = (cursor: string | null) => ({
      where: { expiresAt: { lt: now }, ...afterCursor(cursor) },
      take: SWEEP_PAGE,
      orderBy: { id: 'asc' as const },
      select: { id: true as const },
    });
    const ids = (rows: { id: string }[]) => ({ where: { id: { in: rows.map((r) => r.id) } } });

    // Three explicit calls rather than one loop over a cast array: Prisma's per-model generics are
    // what catch a typo in `where`, and a union of the three delegates erases them.
    return (
      (await sweepPaged<{ id: string }>(
        (c) => this.prisma.emailVerificationToken.findMany(page(c)),
        async (rows) => (await this.prisma.emailVerificationToken.deleteMany(ids(rows))).count,
      )) +
      (await sweepPaged<{ id: string }>(
        (c) => this.prisma.passwordResetToken.findMany(page(c)),
        async (rows) => (await this.prisma.passwordResetToken.deleteMany(ids(rows))).count,
      )) +
      (await sweepPaged<{ id: string }>(
        (c) => this.prisma.emailChangeToken.findMany(page(c)),
        async (rows) => (await this.prisma.emailChangeToken.deleteMany(ids(rows))).count,
      ))
    );
  }

  /** B6 + B9 — read notifications past retention. An unread badge is a product decision, not garbage. */
  private async sweepNotifications(): Promise<number> {
    const cutoff = new Date(Date.now() - NOTIF_RETENTION_D * DAY_MS);
    return sweepPaged<{ id: string }>(
      (cursor) =>
        this.prisma.notification.findMany({
          where: { readAt: { not: null }, createdAt: { lt: cutoff }, ...afterCursor(cursor) },
          take: SWEEP_PAGE,
          orderBy: { id: 'asc' },
          select: { id: true },
        }),
      async (rows) =>
        (await this.prisma.notification.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } })).count,
    );
  }

  /**
   * F-23 B14 — the 90-day rolling window on `Event`. Append-only and never read per-row after the
   * nightly rollup has folded a day into `DailyStat`, so past the cutoff a row is pure garbage.
   *
   * ponytail: if this prune ever slows, move `Event` to monthly partitions and drop a partition
   * instead of deleting rows — do NOT pre-partition. The `at` index this scans is the same one the
   * rollup uses, so the cost is shared until the table is genuinely large.
   */
  private async sweepEvents(): Promise<number> {
    const cutoff = new Date(Date.now() - EVENT_RETENTION_D * DAY_MS);
    return sweepPaged<{ id: string }>(
      (cursor) =>
        this.prisma.event.findMany({
          where: { at: { lt: cutoff }, ...afterCursor(cursor) },
          take: SWEEP_PAGE,
          orderBy: { id: 'asc' },
          select: { id: true },
        }),
      async (rows) =>
        (await this.prisma.event.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } })).count,
    );
  }

  /**
   * AD-10 / GDPR 5(1)(e): the ip and user agent of an action-log row are kept 12 months (the privacy policy's
   * figure), then nulled. The row itself stays: it is the record of what the person did. The `OR` is the
   * predicate of the partial index on createdAt (migration 20261219000000), so the scan only meets rows still
   * holding one.
   */
  private async sweepActionLogClient(): Promise<number> {
    const cutoff = new Date();
    cutoff.setMonth(cutoff.getMonth() - 12);
    return sweepPaged<{ id: string }>(
      (cursor) =>
        this.prisma.userActionLog.findMany({
          where: { createdAt: { lt: cutoff }, OR: [{ ip: { not: null } }, { userAgent: { not: null } }], ...afterCursor(cursor) },
          take: SWEEP_PAGE,
          orderBy: { id: 'asc' },
          select: { id: true },
        }),
      async (rows) =>
        (await this.prisma.userActionLog.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { ip: null, userAgent: null } })).count,
    );
  }

  /**
   * AD-11 retention: a staff read of someone's conversations (`message_oversight_view`) is deleted after
   * MESSAGE_OVERSIGHT_LOG_RETENTION_MONTHS (the privacy policy's figure). Those rows only: the rest of the action
   * log is the record of what people did and stays. The partial index on createdAt for this action (migration
   * 20261216420000) keeps the nightly scan to these rows.
   */
  private async purgeOversightReads(): Promise<number> {
    const cutoff = new Date();
    cutoff.setMonth(cutoff.getMonth() - MESSAGE_OVERSIGHT_LOG_RETENTION_MONTHS);
    const action = 'message_oversight_view';
    return sweepPaged<{ id: string }>(
      (cursor) =>
        this.prisma.userActionLog.findMany({ where: { action, createdAt: { lt: cutoff }, ...afterCursor(cursor) }, take: SWEEP_PAGE, orderBy: { id: 'asc' }, select: { id: true } }),
      async (rows) => (await this.prisma.userActionLog.deleteMany({ where: { id: { in: rows.map((r) => r.id) }, action } })).count,
    );
  }

  /**
   * B7 — every update past retention, unconditionally. Safe because `ScenarioUpdate` is write-only:
   * it is created by the editor gateway and folded into `ydocState` by CS-21 compaction, and **no code path reads
   * a row back**, so a row this old belongs to a session that ended without a save and its bytes
   * cannot surface to any user.
   */
  private async sweepScenarioUpdates(): Promise<number> {
    const cutoff = new Date(Date.now() - SCENARIO_RETENTION_D * DAY_MS);
    return sweepPaged<{ id: string }>(
      (cursor) =>
        this.prisma.scenarioUpdate.findMany({
          where: { createdAt: { lt: cutoff }, ...afterCursor(cursor) },
          take: SWEEP_PAGE,
          orderBy: { id: 'asc' },
          select: { id: true },
        }),
      async (rows) =>
        (await this.prisma.scenarioUpdate.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } }))
          .count,
    );
  }
}
