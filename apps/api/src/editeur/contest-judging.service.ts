import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  CONTEST_PAGE_SIZE,
  type AdminContestDto,
  type AdminContestsResponse,
  type ContestBrief,
  type ContestReviewersResponse,
  type ContestStatusAction,
  type OrganizerContestDto,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { ContestOrganizerService, toDto, type ContestActor } from './contest-organizer.service';

const REVIEWERS_MAX = 100;
const isStaff = (role: string) => role === 'admin' || role === 'maintainer';

/**
 * AD-9: running contests as staff and as a judge. Judging rights are CONTEST-scoped: a reviewer is whoever is
 * the owning editor, staff, or has a `ContestReviewer` row for that contest; nothing here grants a role. Every
 * path resolves to a `ContestActor` for the existing organizer service, so the visibility gates, audit and
 * decisions are the PE-6 ones. Anyone else gets the same 404 as an unknown contest.
 */
@Injectable()
export class ContestJudgingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    private readonly organizer: ContestOrganizerService,
  ) {}

  /** Who may judge this contest (and, with `manage`, appoint reviewers). Role and verification are read from the DB. */
  async actorFor(accountId: string, contestId: string, manage = false): Promise<ContestActor> {
    const [c, acc] = await Promise.all([
      this.prisma.contest.findUnique({ where: { id: contestId }, select: { organizerId: true, publishedAt: true } }),
      this.prisma.account.findUnique({ where: { id: accountId }, select: { role: true, verified: true, deletedAt: true } }),
    ]);
    if (!c || !acc || acc.deletedAt) throw new NotFoundException('Ce concours est introuvable.');
    const staff = isStaff(acc.role);
    const owner = c.organizerId === accountId && acc.role === 'editor' && acc.verified;
    if (!staff && !owner) {
      const row = c.publishedAt ? await this.prisma.contestReviewer.findUnique({ where: { contestId_accountId: { contestId, accountId } }, select: { id: true } }) : null;
      if (!row) throw new NotFoundException('Ce concours est introuvable.');
      if (manage) throw new ForbiddenException();
    }
    // Appointing: the owning editor, an admin, or (for the platform's own contests) a maintainer.
    if (manage && staff && acc.role !== 'admin' && c.organizerId !== null) throw new ForbiddenException();
    return { accountId, organizerId: c.organizerId };
  }

  // ── staff console ──

  async adminList(cursor?: string): Promise<AdminContestsResponse> {
    const rows = await this.prisma.contest.findMany({
      orderBy: { id: 'desc' }, take: CONTEST_PAGE_SIZE + 1, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      include: { organizer: { select: { displayName: true } } },
    });
    const page = rows.slice(0, CONTEST_PAGE_SIZE);
    const counts = new Map(
      (await this.prisma.contestEntry.groupBy({ by: ['contestId'], where: { contestId: { in: page.map((c) => c.id) } }, _count: { _all: true } })).map((r) => [r.contestId, r._count._all]),
    );
    return { items: page.map((c) => ({ ...toDto(c, counts.get(c.id) ?? 0), owner: c.organizer?.displayName ?? null })), nextCursor: rows.length > CONTEST_PAGE_SIZE ? page[page.length - 1].id : null };
  }

  async adminGet(id: string): Promise<AdminContestDto> {
    const c = await this.prisma.contest.findUnique({ where: { id }, select: { organizerId: true, organizer: { select: { displayName: true } } } });
    if (!c) throw new NotFoundException('Ce concours est introuvable.');
    const dto = await this.organizer.get({ accountId: '', organizerId: c.organizerId }, id);
    return { ...dto, owner: c.organizer?.displayName ?? null };
  }

  /** A platform contest: no organizer account, the staff member is the audited actor. */
  adminCreate(accountId: string, brief: ContestBrief): Promise<OrganizerContestDto> {
    return this.organizer.create({ accountId, organizerId: null }, brief);
  }

  /** Platform contests only: an editor's brief is theirs (a staff member moderates it with `close` and the entries). */
  adminUpdate(accountId: string, id: string, brief: ContestBrief): Promise<OrganizerContestDto> {
    return this.organizer.update({ accountId, organizerId: null }, id, brief);
  }

  async setStatus(accountId: string, id: string, action: ContestStatusAction): Promise<AdminContestDto> {
    const c = await this.prisma.contest.findUnique({ where: { id }, select: { organizerId: true } });
    if (!c) throw new NotFoundException('Ce concours est introuvable.');
    const actor = { accountId, organizerId: c.organizerId };
    if (action === 'publish') {
      if (c.organizerId) throw new ConflictException('Un concours éditeur est publié par son organisation.');
      await this.organizer.publish(actor, id);
    } else if (action === 'close') await this.organizer.close(actor, id);
    else await this.organizer.publishResults(actor, id);
    return this.adminGet(id);
  }

  // ── jury ──

  async reviewers(accountId: string, contestId: string): Promise<ContestReviewersResponse> {
    const actor = await this.actorFor(accountId, contestId);
    const canManage = await this.actorFor(accountId, contestId, true).then(() => true, () => false);
    const [rows, owner, entryCount, scored] = await Promise.all([
      this.prisma.contestReviewer.findMany({ where: { contestId }, orderBy: { id: 'asc' }, take: REVIEWERS_MAX, select: { account: { select: { id: true, displayName: true, profileSlug: true } } } }),
      actor.organizerId ? this.prisma.account.findUnique({ where: { id: actor.organizerId }, select: { displayName: true } }) : null,
      this.prisma.contestEntry.count({ where: { contestId, accepted: true } }),
      // One row per (reviewer, entry) already scored: the progress of each juror.
      this.prisma.contestEntryScore.groupBy({ by: ['reviewerId', 'entryId'], where: { entry: { contestId, accepted: true } } }),
    ]);
    const progress = new Map<string, number>();
    for (const s of scored) progress.set(s.reviewerId, (progress.get(s.reviewerId) ?? 0) + 1);
    return {
      items: rows.map((r) => ({ accountId: r.account.id, name: r.account.displayName, slug: r.account.profileSlug, scored: progress.get(r.account.id) ?? 0 })),
      entryCount, owner: owner ? { name: owner.displayName } : null, canManage,
    };
  }

  async addReviewer(accountId: string, contestId: string, targetId: string): Promise<void> {
    await this.actorFor(accountId, contestId, true);
    const [target, count] = await Promise.all([
      this.prisma.account.findFirst({ where: { id: targetId, deletedAt: null }, select: { id: true } }),
      this.prisma.contestReviewer.count({ where: { contestId } }),
    ]);
    if (!target) throw new NotFoundException('Personne introuvable.');
    if (count >= REVIEWERS_MAX) throw new ConflictException(`Un jury compte ${REVIEWERS_MAX} membres au plus.`);
    const title = (await this.prisma.contest.findUniqueOrThrow({ where: { id: contestId }, select: { title: true } })).title;
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.contestReviewer.create({ data: { contestId, accountId: targetId, addedById: accountId } });
        await tx.contestEntryAudit.create({ data: { contestId, actorId: accountId, action: 'reviewer-add', detail: { accountId: targetId } } });
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Cette personne fait déjà partie du jury.');
      throw e;
    }
    await this.notify(targetId, contestId, `Vous avez été désigné pour faire partie du jury de « ${title} ».`, `reviewer-${contestId}-${targetId}`);
  }

  /** The roster changes for the future only: the scores and comments a juror already gave stay on the record. */
  async removeReviewer(accountId: string, contestId: string, targetId: string): Promise<void> {
    await this.actorFor(accountId, contestId, true);
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.contestReviewer.deleteMany({ where: { contestId, accountId: targetId } });
      if (!count) throw new NotFoundException('Cette personne ne fait pas partie du jury.');
      await tx.contestEntryAudit.create({ data: { contestId, actorId: accountId, action: 'reviewer-remove', detail: { accountId: targetId } } });
    });
  }

  private async notify(recipientId: string, contestId: string, message: string, key: string) {
    try {
      await this.queue.enqueue('notifications-fanout', 'contest', { recipientId, type: 'contest', refId: contestId, message }, { idempotencyKey: `contest-${key}` });
    } catch {
      /* best-effort: the appointment is already recorded */
    }
  }
}
