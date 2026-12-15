import { Module, OnModuleInit } from '@nestjs/common';
import { QueueService } from '../queue/queue.service';
import { CHAPTER_RELEASE_SWEEP_JOB } from '../projects/chapter-release';
import { COMPACTION_JOB, CONTEST_RESULTS_SWEEP_JOB, SUPPORT_REPLY_SWEEP_JOB } from '../queue/processors/maintenance.processor';
import { ACTIVITY_DIGEST_JOB } from '../notifications/activity-digest';

/**
 * F-25: no controllers, no providers — this module exists only to own the nightly `maintenance`
 * crons (the retention sweeps and CS-21's compaction live in MaintenanceProcessor). Loaded by AppModule, so the API and
 * the worker both register it; BullMQ de-dups repeatables by pattern, so that is idempotent.
 *
 * 04:00 — one hour after DR-13's 03:00 analytics recompute, so the two nightly jobs do not contend.
 */
@Module({})
export class MaintenanceModule implements OnModuleInit {
  constructor(private readonly queue: QueueService) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.queue.schedule('maintenance', 'gc', {}, { pattern: '0 4 * * *' });
      // CS-21 — the compaction safety net: every 10 minutes, fold the pending ScenarioUpdate rows of
      // any document no browser is compacting (crashed tab, closed laptop) into its ydocState.
      await this.queue.schedule('maintenance', COMPACTION_JOB, {}, { pattern: '*/10 * * * *' });
      await this.queue.schedule('maintenance', CONTEST_RESULTS_SWEEP_JOB, {}, { pattern: '*/10 * * * *' }); // PE-6
      await this.queue.schedule('maintenance', SUPPORT_REPLY_SWEEP_JOB, {}, { pattern: '*/10 * * * *' }); // AD-14
      // F-16 — the weekly activity digest, Monday 07:00 UTC (08:00 or 09:00 in Paris): the week that ended at midnight.
      await this.queue.schedule('maintenance', ACTIVITY_DIGEST_JOB, {}, { pattern: '0 7 * * 1' });
      // CS-9 — releases scheduled chapters whose delayed job was lost.
      await this.queue.schedule('maintenance', CHAPTER_RELEASE_SWEEP_JOB, {}, { pattern: '* * * * *' });
    } catch {
      // Non-fatal: the sweeps are best-effort; Redis may be unavailable at startup
    }
  }
}
