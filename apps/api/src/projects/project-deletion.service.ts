import { ConflictException, ForbiddenException, GoneException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PROJECT_DELETION_GRACE_DAYS, type DeleteProjectResponse } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { GROUP_GATE_CREATORS, canManageProject, isGroupLeader } from './members.service';

const DAY_MS = 24 * 60 * 60 * 1000;
const graceMs = PROJECT_DELETION_GRACE_DAYS * DAY_MS;

const dates = (deletedAt: Date): DeleteProjectResponse => ({
  deletedAt: deletedAt.toISOString(),
  purgeAt: new Date(deletedAt.getTime() + graceMs).toISOString(),
});

/**
 * CS-16 « Supprimer le projet »: soft delete with a grace window, restorable by a leader. The hard
 * purge is a maintenance sweep (project-purge.ts). Deleting never touches the Work, so credits
 * (`WorkCreator`), earnings and anything published survive; a published project cannot be deleted.
 * Every step is written to the group history (`GroupEvent`) and notified: nothing silent.
 */
@Injectable()
export class ProjectDeletionService {
  private readonly logger = new Logger(ProjectDeletionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  async remove(accountId: string, slug: string): Promise<DeleteProjectResponse> {
    const project = await this.load(accountId, slug);
    if (!isGroupLeader(project as never, accountId)) throw new ForbiddenException('Seuls les responsables du projet peuvent le supprimer.');
    if (project.deletedAt) return dates(project.deletedAt); // idempotent
    const now = new Date();
    const stamped = await this.prisma.$transaction(async (tx) => {
      // Conditional update FIRST: it takes the project row lock, so a concurrent publish (which locks the
      // same row, see ChaptersService.publishChapter) either committed before us, and the offline check
      // below sees it, or waits for us and finds the project deleted.
      const { count } = await tx.project.updateMany({ where: { id: project.id, deletedAt: null }, data: { deletedAt: now, deletedById: accountId } });
      if (count === 0) return false; // lost a race with another delete
      const work = await tx.work.findUnique({
        where: { id: project.workId },
        select: { publishedAt: true, chapters: { where: { status: { in: ['published', 'scheduled'] } }, select: { id: true }, take: 1 } },
      });
      if (work?.publishedAt || project.archivedPublishedAt || (work?.chapters.length ?? 0) > 0) {
        throw new ConflictException('Dépubliez d’abord les chapitres publiés.'); // rolls the stamp back
      }
      // The board lists calls without joining the project: close them so a deleted project recruits no one.
      await tx.projectCall.updateMany({ where: { projectId: project.id, status: 'open' }, data: { status: 'closed', closedReason: 'manual' } });
      await tx.groupEvent.create({
        data: { projectId: project.id, workId: project.workId, actorId: accountId, kind: 'project_deleted', after: dates(now) as never },
      });
      return true;
    });
    if (!stamped) return this.remove(accountId, slug); // re-read: the other delete's dates, idempotently
    const purge = new Date(now.getTime() + graceMs).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
    await this.notifyOthers(project, accountId, (who) => `${who} a supprimé le projet « ${project.title} ». Il peut être restauré jusqu’au ${purge}.`);
    return dates(now);
  }

  /** Any manager (leader, co-leader, owner) may undo a delete: a co-leader must be able to reverse a decision that hits them. */
  async restore(accountId: string, slug: string): Promise<DeleteProjectResponse> {
    const project = await this.load(accountId, slug);
    if (!canManageProject(project as never, accountId)) throw new ForbiddenException('Seuls les responsables du projet peuvent le restaurer.');
    const none = { deletedAt: null, purgeAt: null };
    if (!project.deletedAt) return none;
    if (Date.now() - project.deletedAt.getTime() > graceMs) throw new GoneException('Le délai de restauration est dépassé.');
    // conditional, so two concurrent restores write one history event and notify once
    const restored = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.project.updateMany({ where: { id: project.id, deletedAt: { not: null } }, data: { deletedAt: null, deletedById: null } });
      if (!count) return false;
      await tx.groupEvent.create({ data: { projectId: project.id, workId: project.workId, actorId: accountId, kind: 'project_restored' } });
      return true;
    });
    if (!restored) return none;
    await this.notifyOthers(project, accountId, (who) => `${who} a restauré le projet « ${project.title} ».`);
    return none;
  }

  /** Sees deleted rows on purpose (restore needs them), so it does its own membership check: stranger 404 (no leak), member 403 later. */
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
    const to = new Set([project.ownerId, ...project.work.creators.map((c) => c.accountId)]);
    to.delete(actorId);
    // One failure must not starve the rest of the group.
    for (const recipientId of to) {
      await this.notifications
        .create({ recipientId, type: 'project_activity', refId: project.id, sourceUserId: actorId, message: text })
        .catch((e: Error) => this.logger.error(`CS-16 notification failed for ${project.id}: ${e.message}`));
    }
  }
}
