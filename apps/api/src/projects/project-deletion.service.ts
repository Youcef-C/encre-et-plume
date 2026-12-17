import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  PROJECT_DELETION_GRACE_DAYS,
  type DeleteProjectRequest,
  type DeleteProjectResponse,
  type ProjectDeletionPreview,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RedisService } from '../redis/redis.service';
import { QueueService } from '../queue/queue.service';
import { EmailService } from '../email/email.service';
import {
  LIVE_SUBSCRIPTION,
  cancelSupportRows,
  checkoutExpireJob,
  liveSupports,
  openCheckouts,
  supportCancelJobs,
  tellSupporters,
} from '../payments/stop-supports';
import { GROUP_GATE_CREATORS, isGroupLeader } from './members.service';
import { afterChaptersOffline, takeChaptersOffline } from './chapter-unpublish';

const DAY_MS = 24 * 60 * 60 * 1000;
const graceMs = PROJECT_DELETION_GRACE_DAYS * DAY_MS;

const dates = (deletedAt: Date): DeleteProjectResponse => ({
  deletedAt: deletedAt.toISOString(),
  purgeAt: new Date(deletedAt.getTime() + graceMs).toISOString(),
});

const LEADER_ONLY = 'Seuls les responsables du projet peuvent le supprimer.';
const TITLE_MISMATCH = 'Le titre saisi ne correspond pas au titre du projet.';
const NOT_ACKNOWLEDGED = 'Confirmez que le lectorat n’aura plus accès aux chapitres en ligne et programmés.';
/** A long series runs ~4 statements per online chapter plus a bulk enqueue: Prisma's 5 s default is too short (like BAN_TX_OPTIONS, ERASURE_TX). */
const DELETE_TX = { maxWait: 10_000, timeout: 30_000 } as const;
/** The idempotency-key prefix of every job and notice a project delete queues for its supporters. */
const DELETED = 'project-deleted';

/**
 * CS-16 « Supprimer le projet »: soft delete with a grace window, then the hard purge, a maintenance
 * sweep (project-purge.ts). No restore (owner decision 2026-12-15, « No restore for now »). Deleting takes the
 * published and scheduled chapters offline in the same transaction, with PUB-1's own state change (owner,
 * 2026-12-17: « just remove them when deleting the project », replacing « Dépubliez d'abord »). The Work row,
 * its credits (`WorkCreator`), earnings, split history, payouts and receipts are never touched. The work's live
 * supports stop like a removed collection's (owner, 2026-12-17: « Cancel and notify »; payments/stop-supports.ts).
 * Safeguards, re-checked here whatever the client did: leader-only, the exact title typed, and the readers
 * acknowledgement while a chapter is online. Every step is written to the group history (`GroupEvent`) and
 * notified: nothing silent.
 */
@Injectable()
export class ProjectDeletionService {
  private readonly logger = new Logger(ProjectDeletionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    // PUB-1's after-commit step: the cached work page and public lists stop serving the deleted work at once.
    private readonly redis: RedisService,
    // MR-7 carry: the supports' provider cancels (account-erasure queue) and the supporters' « page closed » notice.
    private readonly queue: QueueService,
    private readonly email: EmailService,
  ) {}

  /** GET /projects/:slug/deletion: what deleting now does, for the leader's confirm dialog. */
  async preview(accountId: string, slug: string): Promise<ProjectDeletionPreview> {
    const project = await this.load(accountId, slug);
    if (!isGroupLeader(project as never, accountId)) throw new ForbiddenException(LEADER_ONLY);
    const [published, scheduled, openCalls, supports] = await Promise.all([
      this.prisma.chapter.count({ where: { workId: project.workId, status: 'published' } }),
      this.prisma.chapter.count({ where: { workId: project.workId, status: 'scheduled' } }),
      this.prisma.projectCall.count({ where: { projectId: project.id, status: 'open' } }),
      this.prisma.subscription.count({ where: { scope: 'project', scopeId: project.workId, status: { in: LIVE_SUBSCRIPTION } } }),
    ]);
    return { published, scheduled, openCalls, supports, members: others(project, accountId).size, purgeAt: new Date(Date.now() + graceMs).toISOString() };
  }

  async remove(accountId: string, slug: string, confirm: DeleteProjectRequest): Promise<DeleteProjectResponse> {
    const project = await this.load(accountId, slug);
    if (!isGroupLeader(project as never, accountId)) throw new ForbiddenException(LEADER_ONLY);
    if (confirm.title !== project.title) throw new BadRequestException(TITLE_MISMATCH);
    if (project.deletedAt) return dates(project.deletedAt); // idempotent
    const now = new Date();
    const offline = await this.prisma.$transaction(async (tx) => {
      // Conditional update FIRST: it takes the project row lock, so a concurrent publish (which locks the
      // same row, see commitChapterPublish) either committed before us, and the read below takes its chapter
      // offline, or waits for us and finds the project deleted.
      const { count } = await tx.project.updateMany({ where: { id: project.id, deletedAt: null }, data: { deletedAt: now, deletedById: accountId } });
      if (count === 0) return null; // lost a race with another delete
      const live = await tx.chapter.findMany({
        where: { workId: project.workId, status: { in: ['published', 'scheduled'] } },
        select: { id: true, number: true, title: true, status: true },
        orderBy: { number: 'asc' },
      });
      // Read under the lock: a chapter published since the dialog opened still needs the acknowledgement.
      if (live.length && confirm.acknowledge !== true) throw new BadRequestException(NOT_ACKNOWLEDGED); // rolls the stamp back
      // Always run, even with nothing online: it also clears a stale catalogue date, so the work stops being public.
      await takeChaptersOffline(tx, { projectId: project.id, workId: project.workId, actorId: accountId }, live);
      // The board lists calls without joining the project: close them so a deleted project recruits no one.
      await tx.projectCall.updateMany({ where: { projectId: project.id, status: 'open' }, data: { status: 'closed', closedReason: 'manual' } });
      const supports = await liveSupports(tx, project.workId);
      const open = await openCheckouts(tx, project.workId);
      await tx.groupEvent.create({
        data: { projectId: project.id, workId: project.workId, actorId: accountId, kind: 'project_deleted', after: { ...dates(now), supportsStopped: supports.length } as never },
      });
      // The supports stop the way a removed collection's do, decided last so nothing above can still refuse: every
      // provider cancel queued in one bulk call (a queue outage rolls the whole delete back, nothing kept), then the
      // rows, both before the commit (controller ruling: safer than after it, the collections trade-off). The open
      // checkouts ride the same call with the erasure's expire job; one that still completes is caught by the ledger
      // (a deleted project's work is closed: ledger.ts closedAt) or, paid just before, by that job.
      await this.queue.enqueueBulk('account-erasure', [
        ...supportCancelJobs(supports, DELETED),
        ...open.subscriptions.map((c) => checkoutExpireJob(c.id, { sessionId: c.checkoutRef!, subscriptionId: c.id, reason: 'project_deleted' }, DELETED)),
        ...open.donations.map((c) => checkoutExpireJob(c.id, { sessionId: c.checkoutRef! }, DELETED)),
      ]);
      await cancelSupportRows(tx, supports);
      return { chapters: live.map((c) => c.id), supports };
    }, DELETE_TX);
    if (!offline) return this.remove(accountId, slug, confirm); // re-read: the other delete's dates, idempotently
    const purge = new Date(now.getTime() + graceMs).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
    const gone = offline.chapters.length ? ' Ses chapitres en ligne et programmés sont retirés de la lecture.' : '';
    const stopped = offline.supports.length ? ' Les soutiens mensuels de l’œuvre sont arrêtés.' : '';
    await this.notifyOthers(project, accountId, (who) => `${who} a supprimé le projet « ${project.title} ».${gone}${stopped} Il sera supprimé définitivement le ${purge}.`);
    await tellSupporters({ queue: this.queue, email: this.email, logger: this.logger }, project.work.title, offline.supports, DELETED);
    // The deletion is committed: a counter or cache failure must not answer an error for it.
    await afterChaptersOffline(this.prisma, this.redis, this.logger, project.workId, offline.chapters).catch((e: Error) =>
      this.logger.error(`CS-16 post-delete sync failed for ${project.id}: ${e.message}`),
    );
    return dates(now);
  }

  /** Sees deleted rows on purpose (a repeated delete answers its dates), so it does its own membership check: stranger 404 (no leak), member 403 later. */
  private async load(accountId: string, slug: string) {
    const project = await this.prisma.project.findUnique({
      where: { slug },
      include: { work: { include: { creators: GROUP_GATE_CREATORS } } },
    });
    const member = project && (project.ownerId === accountId || project.work?.creators.some((c) => c.accountId === accountId));
    if (!project || !project.work || !member) throw new NotFoundException('Projet introuvable');
    return project as typeof project & { work: NonNullable<typeof project.work> };
  }

  private async notifyOthers(
    project: { id: string; ownerId: string; work: { creators: { accountId: string }[] } },
    actorId: string,
    message: (actorName: string) => string,
  ): Promise<void> {
    let text: string;
    try {
      const actor = await this.prisma.account.findUnique({ where: { id: actorId }, select: { displayName: true } });
      text = message(actor?.displayName ?? 'Une personne responsable');
    } catch (e) {
      this.logger.error(`CS-16 notification skipped for ${project.id}: ${(e as Error).message}`);
      return;
    }
    const to = others(project, actorId);
    // One failure must not starve the rest of the group.
    for (const recipientId of to) {
      await this.notifications
        .create({ recipientId, type: 'project_activity', refId: project.id, sourceUserId: actorId, message: text })
        .catch((e: Error) => this.logger.error(`CS-16 notification failed for ${project.id}: ${e.message}`));
    }
  }
}

/** Everyone in the group but the actor: who is notified, who loses access. */
function others(project: { ownerId: string; work: { creators: { accountId: string }[] } }, actorId: string): Set<string> {
  const to = new Set([project.ownerId, ...project.work.creators.map((c) => c.accountId)]);
  to.delete(actorId);
  return to;
}
