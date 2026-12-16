import { ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  type AdminContestCounts,
  type AdminContestDto,
  type AdminListResponse,
  type OrganizerContestState,
  type ContestBrief,
  type ContestReviewersResponse,
  type ContestStatusAction,
  type OrganizerContestDto,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { ContestOrganizerService, toDto, type ContestActor } from './contest-organizer.service';
import { dateRange, oneOf, pageArgs, type AdminListQuery, type AdminListSpec } from '../admin-list/admin-list';

const REVIEWERS_MAX = 100;
/** AD-9: an editor's contest waiting for the staff's approval. */
const PENDING = { publishedAt: null, submittedAt: { not: null } };
export const CONTEST_STATES = ['draft', 'pending', 'live', 'closed', 'results'] as const satisfies readonly OrganizerContestState[];
export const CONTEST_STATE_LABEL: Record<OrganizerContestState, string> = { draft: 'Brouillon', pending: 'En attente', live: 'En cours', closed: 'Terminé', results: 'Résultats publiés' };
export const CONTESTS_LIST_SPEC = {
  sorts: ['title', 'owner', 'deadline', 'entries', 'createdAt'],
  defaultSort: 'createdAt',
  defaultDir: 'desc',
  filters: ['state', 'owner', 'deadlineFrom', 'deadlineTo', 'createdFrom', 'createdTo'],
} as const satisfies AdminListSpec<string, string>;
export type ContestsListQuery = AdminListQuery<(typeof CONTESTS_LIST_SPEC.sorts)[number], (typeof CONTESTS_LIST_SPEC.filters)[number]>;

/** The derived state as columns (mirrors `stateOf`: draft, pending, results, then live = open, closed = not open). */
function stateWhere(s: (typeof CONTEST_STATES)[number]): Prisma.ContestWhereInput {
  const now = new Date();
  const published = { publishedAt: { not: null }, resultsPublishedAt: null };
  const open = { active: true, OR: [{ endsAt: null }, { endsAt: { gt: now } }] };
  if (s === 'draft') return { publishedAt: null, submittedAt: null };
  if (s === 'pending') return PENDING;
  if (s === 'results') return { publishedAt: { not: null }, resultsPublishedAt: { not: null } };
  return s === 'live' ? { ...published, ...open } : { ...published, NOT: open };
}

/** `judge` any juror; `operate` the owning editor or staff; `manage` appoint jurors (owner, admin, maintainer on platform contests); `staff` staff only. */
export type JudgingMode = 'judge' | 'operate' | 'manage' | 'staff';
const isStaff = (role: string) => role === 'admin' || role === 'maintainer';

/**
 * AD-9: running contests as staff and as a judge. Judging rights are CONTEST-scoped: a reviewer is whoever is
 * the owning editor, staff, or has a `ContestReviewer` row for that contest; nothing here grants a role. Every
 * path resolves to a `ContestActor` for the existing organizer service, so the visibility gates, audit and
 * decisions are the PE-6 ones. Anyone else gets the same 404 as an unknown contest.
 */
@Injectable()
export class ContestJudgingService {
  private readonly logger = new Logger(ContestJudgingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    private readonly organizer: ContestOrganizerService,
  ) {}

  /** Who may act on this contest, per `mode`. Role and verification are read from the DB. */
  async actorFor(accountId: string, contestId: string, mode: JudgingMode = 'judge'): Promise<ContestActor> {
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
      if (mode !== 'judge') throw new ForbiddenException();
    }
    if (mode === 'staff' && !staff) throw new ForbiddenException();
    // Appointing: the owning editor, an admin, or (for the platform's own contests) a maintainer.
    if (mode === 'manage' && staff && acc.role !== 'admin' && c.organizerId !== null) throw new ForbiddenException();
    return { accountId, organizerId: c.organizerId };
  }

  // ── staff console ──

  private adminWhere(q: ContestsListQuery): Prisma.ContestWhereInput {
    const state = oneOf(q.filters.state, CONTEST_STATES, 'state');
    const owner = oneOf(q.filters.owner, ['platform', 'editor'] as const, 'owner');
    const deadline = dateRange(q.filters, 'deadline');
    const created = dateRange(q.filters, 'created');
    const contains = (v: string) => ({ contains: v, mode: 'insensitive' as const });
    const and: Prisma.ContestWhereInput[] = [
      ...(state ? [{ OR: state.map(stateWhere) }] : []),
      ...(owner && owner.length === 1 ? [{ organizerId: owner[0] === 'platform' ? null : { not: null } }] : []),
      ...(deadline ? [{ endsAt: deadline }] : []),
      ...(created ? [{ createdAt: created }] : []),
      ...(q.ids ? [{ id: { in: q.ids } }] : []),
      ...(q.q ? [{ OR: [{ title: contains(q.q) }, { theme: contains(q.q) }, { organizer: { displayName: contains(q.q) } }] }] : []),
    ];
    return and.length ? { AND: and } : {};
  }

  private adminOrder(q: ContestsListQuery): Prisma.ContestOrderByWithRelationInput[] {
    const by: Prisma.ContestOrderByWithRelationInput =
      q.sort === 'owner' ? { organizer: { displayName: q.dir } } : q.sort === 'deadline' ? { endsAt: q.dir } : q.sort === 'entries' ? { entries: { _count: q.dir } } : { [q.sort]: q.dir };
    return [by, { id: 'desc' }];
  }

  async adminList(q: ContestsListQuery): Promise<AdminListResponse<AdminContestDto>> {
    const where = this.adminWhere(q);
    const [rows, total] = await Promise.all([
      this.prisma.contest.findMany({ where, orderBy: this.adminOrder(q), ...pageArgs(q), include: { organizer: { select: { displayName: true } } } }),
      this.prisma.contest.count({ where }),
    ]);
    const counts = new Map(
      (await this.prisma.contestEntry.groupBy({ by: ['contestId'], where: { contestId: { in: rows.map((c) => c.id) } }, _count: { _all: true } })).map((r) => [r.contestId, r._count._all]),
    );
    return { items: rows.map((c) => ({ ...toDto(c, counts.get(c.id) ?? 0), owner: c.organizer?.displayName ?? null })), page: q.page, size: q.size, total };
  }

  adminCount(q: ContestsListQuery): Promise<number> {
    return this.prisma.contest.count({ where: this.adminWhere(q) });
  }

  /** CSV rows (a CSV stays a flat, readable record: no brief text, only what the table shows). */
  async adminExportRows(q: ContestsListQuery, skip: number, take: number): Promise<(string | number | Date | null)[][]> {
    const rows = await this.prisma.contest.findMany({ where: this.adminWhere(q), orderBy: this.adminOrder(q), skip, take, include: { organizer: { select: { displayName: true } }, _count: { select: { entries: true } } } });
    return rows.map((c) => [c.title, c.organizer?.displayName ?? 'Plateforme', CONTEST_STATE_LABEL[toDto(c, 0).state], c.endsAt, c._count.entries, c.createdAt, c.publishedAt]);
  }

  /** The approval queue's size, for the console's « Concours » badge. */
  async adminCounts(): Promise<AdminContestCounts> {
    return { pending: await this.prisma.contest.count({ where: PENDING }) };
  }

  async adminGet(id: string): Promise<AdminContestDto> {
    const c = await this.prisma.contest.findUnique({ where: { id }, include: { organizer: { select: { displayName: true } } } });
    if (!c) throw new NotFoundException('Ce concours est introuvable.');
    const entryCount = await this.prisma.contestEntry.count({ where: { contestId: id } });
    return { ...toDto(c, entryCount), owner: c.organizer?.displayName ?? null };
  }

  /** A platform contest: no organizer account, the staff member is the audited actor. */
  adminCreate(accountId: string, brief: ContestBrief): Promise<OrganizerContestDto> {
    return this.organizer.create({ accountId, organizerId: null }, brief);
  }

  /** Platform contests only: an editor's brief is theirs (a staff member moderates it with `close` and the entries). */
  adminUpdate(accountId: string, id: string, brief: ContestBrief): Promise<OrganizerContestDto> {
    return this.organizer.update({ accountId, organizerId: null }, id, brief);
  }

  async setStatus(accountId: string, id: string, action: ContestStatusAction, reason?: string, submittedAt?: string): Promise<AdminContestDto> {
    const c = await this.prisma.contest.findUnique({ where: { id }, select: { organizerId: true } });
    if (!c) throw new NotFoundException('Ce concours est introuvable.');
    const actor = { accountId, organizerId: c.organizerId };
    if (action === 'publish') {
      if (c.organizerId) throw new ConflictException('Un concours éditeur est approuvé, pas publié directement.');
      await this.organizer.publish(actor, id);
    } else if (action === 'approve' || action === 'reject') {
      if (!c.organizerId) throw new ConflictException("Un concours de la plateforme se publie sans approbation.");
      await this.organizer.review(actor, id, action === 'approve' ? 'approve' : 'refuse', reason, submittedAt);
    } else if (action === 'close') await this.organizer.close(actor, id);
    else await this.organizer.publishResults(actor, id);
    return this.adminGet(id);
  }

  // ── jury ──

  async reviewers(accountId: string, contestId: string): Promise<ContestReviewersResponse> {
    const actor = await this.actorFor(accountId, contestId);
    const canManage = await this.actorFor(accountId, contestId, 'manage').then(() => true, () => false);
    // Progress is for the owner and staff: a plain juror does not see how far the others got.
    const seesProgress = await this.actorFor(accountId, contestId, 'operate').then(() => true, () => false);
    const [rows, owner, entryCount, scored] = await Promise.all([
      this.prisma.contestReviewer.findMany({ where: { contestId }, orderBy: { id: 'asc' }, take: REVIEWERS_MAX, select: { account: { select: { id: true, displayName: true, profileSlug: true } } } }),
      actor.organizerId ? this.prisma.account.findUnique({ where: { id: actor.organizerId }, select: { id: true, displayName: true } }) : null,
      this.prisma.contestEntry.count({ where: { contestId, accepted: true } }),
      // Entries each reviewer already scored (distinct, not criterion rows), counted in SQL.
      seesProgress
        ? this.prisma.$queryRaw<{ reviewerId: string; n: number }[]>`SELECT s."reviewerId", COUNT(DISTINCT s."entryId")::int AS n FROM "ContestEntryScore" s JOIN "ContestEntry" e ON e.id = s."entryId" WHERE e."contestId" = ${contestId}::uuid AND e.accepted GROUP BY s."reviewerId"`
        : [],
    ]);
    const progress = new Map(scored.map((s) => [s.reviewerId, s.n]));
    const mine = (id: string) => (seesProgress ? (progress.get(id) ?? 0) : null);
    return {
      items: rows.map((r) => ({ accountId: r.account.id, name: r.account.displayName, slug: r.account.profileSlug, scored: mine(r.account.id) })),
      entryCount, owner: owner ? { name: owner.displayName, scored: mine(owner.id) } : null, canManage,
    };
  }

  async addReviewer(accountId: string, contestId: string, targetId: string): Promise<void> {
    await this.actorFor(accountId, contestId, 'manage');
    const [target, count] = await Promise.all([
      this.prisma.account.findFirst({ where: { id: targetId, deletedAt: null }, select: { id: true } }),
      this.prisma.contestReviewer.count({ where: { contestId } }),
    ]);
    if (!target) throw new NotFoundException('Personne introuvable.');
    if (count >= REVIEWERS_MAX) throw new ConflictException(`Un jury compte ${REVIEWERS_MAX} membres au plus.`);
    const { title, publishedAt } = await this.prisma.contest.findUniqueOrThrow({ where: { id: contestId }, select: { title: true, publishedAt: true } });
    let appointment: string;
    try {
      appointment = await this.prisma.$transaction(async (tx) => {
        const row = await tx.contestReviewer.create({ data: { contestId, accountId: targetId, addedById: accountId }, select: { id: true } });
        await tx.contestEntryAudit.create({ data: { contestId, actorId: accountId, action: 'reviewer-add', detail: { accountId: targetId } } });
        return row.id;
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Cette personne fait déjà partie du jury.');
      throw e;
    }
    // PE-6: a juror hears of it once the contest is live (ContestOrganizerService.tellJury, same key), never on a draft.
    if (publishedAt) await this.notify(targetId, contestId, `Vous faites désormais partie du jury de « ${title} ».`, `reviewer-${appointment}`); // the row's id: a re-appointment is a new notice
  }

  /** The roster changes for the future only: the scores and comments a juror already gave stay on the record. */
  async removeReviewer(accountId: string, contestId: string, targetId: string): Promise<void> {
    await this.actorFor(accountId, contestId, 'manage');
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.contestReviewer.deleteMany({ where: { contestId, accountId: targetId } });
      if (!count) throw new NotFoundException('Cette personne ne fait pas partie du jury.');
      await tx.contestEntryAudit.create({ data: { contestId, actorId: accountId, action: 'reviewer-remove', detail: { accountId: targetId } } });
    });
  }

  private async notify(recipientId: string, contestId: string, message: string, key: string) {
    try {
      await this.queue.enqueue('notifications-fanout', 'contest', { recipientId, type: 'contest_jury', refId: contestId, message }, { idempotencyKey: `contest-jury-${key}` });
    } catch {
      this.logger.warn(`Jury notification enqueue failed for contest ${contestId}`); // best-effort: the appointment is already recorded; no recipient data in the log
    }
  }
}
