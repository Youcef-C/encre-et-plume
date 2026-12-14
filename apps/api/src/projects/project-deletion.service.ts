import { ConflictException, ForbiddenException, GoneException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PROJECT_DELETION_GRACE_DAYS, type DeleteProjectResponse } from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { GROUP_GATE_CREATORS, isGroupLeader } from './members.service';
import { isMemberOf } from './projects.service';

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
    const project = await this.loadLeaderProject(accountId, slug, 'Seuls les responsables du projet peuvent le supprimer.');
    if (project.deletedAt) return dates(project.deletedAt); // idempotent
    const work = project.work;
    if (work.publishedAt || project.archivedPublishedAt || work.chapters.length > 0) {
      throw new ConflictException('Dépubliez d’abord les chapitres publiés.');
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.project.update({ where: { id: project.id }, data: { deletedAt: now, deletedById: accountId } });
      // The board lists calls without joining the project: close them so a deleted project recruits no one.
      await tx.projectCall.updateMany({ where: { projectId: project.id, status: 'open' }, data: { status: 'closed', closedReason: 'manual' } });
      await tx.groupEvent.create({
        data: { projectId: project.id, actorId: accountId, kind: 'project_deleted', after: dates(now) as never },
      });
    });
    const purge = new Date(now.getTime() + graceMs).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
    await this.notifyOthers(project, accountId, (who) => `${who} a supprimé le projet « ${project.title} ». Il peut être restauré jusqu’au ${purge}.`);
    return dates(now);
  }

  async restore(accountId: string, slug: string): Promise<DeleteProjectResponse> {
    const project = await this.loadLeaderProject(accountId, slug, 'Seuls les responsables du projet peuvent le restaurer.');
    const none = { deletedAt: null, purgeAt: null };
    if (!project.deletedAt) return none;
    if (Date.now() - project.deletedAt.getTime() > graceMs) throw new GoneException('Le délai de restauration est dépassé.');
    await this.prisma.$transaction(async (tx) => {
      await tx.project.update({ where: { id: project.id }, data: { deletedAt: null, deletedById: null } });
      await tx.groupEvent.create({ data: { projectId: project.id, actorId: accountId, kind: 'project_restored' } });
    });
    await this.notifyOthers(project, accountId, (who) => `${who} a restauré le projet « ${project.title} ».`);
    return none;
  }

  /** Includes deleted rows on purpose (restore needs them). Stranger 404 (no leak), member 403. */
  private async loadLeaderProject(accountId: string, slug: string, forbidden: string) {
    const project = await this.prisma.project.findUnique({
      where: { slug },
      include: {
        work: {
          include: {
            creators: GROUP_GATE_CREATORS,
            chapters: { where: { status: { in: ['published', 'scheduled'] } }, select: { id: true }, take: 1 },
          },
        },
      },
    });
    if (!project || !project.work || !isMemberOf(project as never, accountId)) throw new NotFoundException('Projet introuvable');
    if (!isGroupLeader(project as never, accountId)) throw new ForbiddenException(forbidden);
    return project as typeof project & { work: NonNullable<typeof project.work> };
  }

  private async notifyOthers(
    project: { id: string; ownerId: string; work: { creators: { accountId: string }[] } },
    actorId: string,
    message: (actorName: string) => string,
  ): Promise<void> {
    try {
      const actor = await this.prisma.account.findUnique({ where: { id: actorId }, select: { displayName: true } });
      const text = message(actor?.displayName ?? 'Une personne responsable');
      const to = new Set([project.ownerId, ...project.work.creators.map((c) => c.accountId)]);
      to.delete(actorId);
      for (const recipientId of to) {
        await this.notifications.create({ recipientId, type: 'project_activity', refId: project.id, sourceUserId: actorId, message: text });
      }
    } catch (e) {
      this.logger.error(`CS-16 notification failed for ${project.id}: ${(e as Error).message}`);
    }
  }
}
