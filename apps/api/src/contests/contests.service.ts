import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  ANONYMIZED_DISPLAY_NAME,
  hasPlus18Genre,
  PLUS18_GENRE_LABELS,
  isWork18Plus,
  type ContestDetail,
  type ContestEntriesResponse,
  type ContestEntryCreated,
  type ContestEntryFeedback,
  type ContestEntryItem,
  type ContestListResponse,
  type ContestStatus,
  type ContestSubmissionOptions,
  type EnterContestRequest,
} from '@encre-et-plume/shared';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { BlocksService } from '../blocks/blocks.service';
import { AgeGateService } from '../age-gate/age-gate.service';
import { NotificationsService } from '../notifications/notifications.service';
import { QueueService } from '../queue/queue.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';
import { rightsAllow } from '../projects/rights';

/** CS-11: the group did not grant « Participation aux concours » (or not every member accepted the terms yet). */
export const CONTEST_RIGHTS_REFUSED = "Le groupe de cette œuvre n'a pas encore autorisé la participation aux concours : chaque membre doit l'accepter dans Droits & licence.";

const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 50;
const OPTIONS_LIMIT = 100; // ponytail: no pagination on the picker, add a search when someone has more
const isP2002 = (e: unknown) => typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002';
const isP2003 = (e: unknown) => typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2003';
const take = (limit?: number) => Math.min(Math.max(limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);

type ContestRow = { id: string; endsAt: Date | null; active: boolean; publicVoting: boolean; resultsPublishedAt: Date | null };

/** F-14 (owner 2026-12-15): an erased participant's entry stays in its contest; the person reads « Utilisateur supprimé ». */
export const entrant = (p: { id: string; displayName: string; profileSlug: string; avatar: string | null; deletedAt: Date | null }) =>
  p.deletedAt ? { id: p.id, name: ANONYMIZED_DISPLAY_NAME, slug: null, avatar: null } : { id: p.id, name: p.displayName, slug: p.profileSlug, avatar: p.avatar };

/** Who acts for an entry (withdraws it, reads its feedback): its participant, or (owner 2026-12-15) a live current
 *  co-author of its work once the participant's account is erased. */
const actsFor = (accountId: string): Prisma.ContestEntryWhereInput => ({
  OR: [{ participantId: accountId }, { participant: { deletedAt: { not: null } }, work: { creators: { some: { accountId, retiredAt: null } } } }],
});

/** Who hears about an entry (owner 2026-12-15): its participant; once erased, the live current co-authors of its work
 *  instead (nobody for an erased artist's illustration). Select `ENTRY_AUDIENCE` with the entry. */
export const ENTRY_AUDIENCE = {
  participantId: true,
  participant: { select: { deletedAt: true } },
  work: { select: { creators: { where: { retiredAt: null, account: { deletedAt: null } }, select: { accountId: true } } } },
} as const;
export const entryAudience = (e: { participantId: string; participant: { deletedAt: Date | null }; work: { creators: { accountId: string }[] } | null }): string[] =>
  e.participant.deletedAt ? (e.work?.creators ?? []).map((c) => c.accountId) : [e.participantId];

/** Ruling (AD-9 fix round 1): a submission withdrawn from a contest never comes back to it (no « reroll » of its votes
 *  and jury scores). The `withdraw` audit row, which names the submission, is the marker. */
export const WITHDRAWN_REFUSED = 'Cette participation a été retirée de ce concours : elle ne peut pas y être présentée de nouveau.';
export async function wasWithdrawn(prisma: Pick<PrismaService, 'contestEntryAudit'>, contestId: string, sub: { workId?: string | null; illustrationId?: string | null }): Promise<boolean> {
  const [key, value] = sub.workId ? ['workId', sub.workId] : ['illustrationId', sub.illustrationId!];
  return !!(await prisma.contestEntryAudit.findFirst({ where: { contestId, action: 'withdraw', detail: { path: [key], equals: value } }, select: { id: true } }));
}

/** Public voting is only open while the contest is, and until results are out. */
function assertVotingOpen(c: ContestRow): void {
  if (!c.publicVoting || !isOpen(c) || c.resultsPublishedAt) throw new BadRequestException('Le vote du public est fermé pour ce concours.');
}

/** One definition of « open », shared by the list filter, the status badge, entering and voting. */
const isOpen = (c: Pick<ContestRow, 'endsAt' | 'active'>) => c.active && (!c.endsAt || c.endsAt > new Date());
const statusOf = (c: Pick<ContestRow, 'endsAt' | 'active'>): ContestStatus => (isOpen(c) ? 'active' : 'closed');

/**
 * PUB-7 contest participation. Contest entries are user content: reads apply the visibility gates
 * (published target, accepted entry, live account, blocks, 18+). PE-6 creates contests and AD-9 judges
 * them, both on the columns and tables read here.
 */
@Injectable()
export class ContestsService {
  private readonly logger = new Logger(ContestsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly blocks: BlocksService,
    private readonly ageGate: AgeGateService,
    private readonly notifications: NotificationsService,
    private readonly queue: QueueService,
  ) {}

  async list(opts: { status?: string; cursor?: string; limit?: number; viewerId?: string; identityDegraded?: boolean }): Promise<ContestListResponse> {
    if (opts.status && opts.status !== 'active' && opts.status !== 'closed') throw new BadRequestException('Statut inconnu.');
    const now = new Date();
    const published = { publishedAt: { not: null } };
    const where: Prisma.ContestWhereInput =
      opts.status === 'active'
        ? { ...published, active: true, OR: [{ endsAt: null }, { endsAt: { gt: now } }] }
        : opts.status === 'closed'
          ? { ...published, OR: [{ active: false }, { endsAt: { lte: now } }] }
          : published;
    const n = take(opts.limit);
    const rows = await this.prisma.contest.findMany({
      where,
      // Open ones: soonest deadline first. Closed ones: most recently ended first.
      orderBy: [{ endsAt: opts.status === 'closed' ? { sort: 'desc', nulls: 'last' } : { sort: 'asc', nulls: 'last' } }, { id: 'desc' }],
      take: n + 1,
      ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, n);
    const counts = await this.entryCounts(page.map((c) => c.id), await this.hidesAdult(opts.viewerId, opts.identityDegraded));
    return {
      items: page.map((c) => ({
        id: c.id, title: c.title, description: c.description, theme: c.theme,
        deadline: c.endsAt?.toISOString() ?? null, entryCount: counts.get(c.id) ?? 0, status: statusOf(c),
      })),
      nextCursor: rows.length > n ? page[n - 1].id : null,
    };
  }

  async get(id: string, viewerId: string | undefined, identityDegraded = false): Promise<ContestDetail> {
    const c = await this.find(id);
    const [counts, mine, juror] = await Promise.all([
      this.entryCounts([id], await this.hidesAdult(viewerId, identityDegraded)),
      viewerId ? this.prisma.contestEntry.findFirst({ where: { contestId: id, participantId: viewerId }, select: { id: true } }) : null,
      viewerId ? this.prisma.contestReviewer.findUnique({ where: { contestId_accountId: { contestId: id, accountId: viewerId } }, select: { id: true } }) : null,
    ]);
    return {
      id: c.id, title: c.title, description: c.description, theme: c.theme,
      deadline: c.endsAt?.toISOString() ?? null, entryCount: counts.get(id) ?? 0, status: statusOf(c),
      rules: c.rules, prizes: c.prizes, publicVoting: c.publicVoting,
      resultsPublished: !!c.resultsPublishedAt, myEntryId: mine?.id ?? null, isJuror: !!juror,
      presentedBy: c.branding ?? (c.organizerId ? null : 'Encre & Plume'),
    };
  }

  /**
   * The caller's own published works (active creator) and illustrations: what they may enter. `viewer` is set when
   * someone else looks (staff adding an entry for a creator): 18+ items are then dropped unless that viewer passes the DR-10 gate.
   */
  async submissionOptions(
    accountId: string,
    viewer?: { accountId: string; identityDegraded: boolean },
    workWhere: Prisma.WorkWhereInput = {}, // CS-11: the editor space narrows to works not withdrawn from it
  ): Promise<ContestSubmissionOptions> {
    const [works, illustrations] = await Promise.all([
      this.prisma.work.findMany({
        where: { ...workWhere, ...PUBLIC_CONTENT, creators: { some: { accountId, retiredAt: null } } },
        orderBy: { id: 'desc' }, take: OPTIONS_LIMIT, select: { id: true, title: true, coverImage: true, audienceRating: true },
      }),
      this.prisma.illustration.findMany({
        where: { artistId: accountId, ...PUBLIC_CONTENT },
        orderBy: { id: 'desc' }, take: OPTIONS_LIMIT, select: { id: true, title: true, image: true, genres: true },
      }),
    ]);
    const is18 = { work: (w: { audienceRating: string }) => isWork18Plus(w.audienceRating), illustration: (i: { genres: string[] }) => hasPlus18Genre(i.genres) };
    let keepAdult = true;
    if (viewer && (works.some(is18.work) || illustrations.some(is18.illustration))) {
      try {
        await this.ageGate.assertMayView18Plus(viewer.accountId, viewer.identityDegraded);
      } catch (e) {
        if (!(e instanceof ForbiddenException)) throw e; // degraded identity is a 503, never a leak
        keepAdult = false;
      }
    }
    return {
      works: works.filter((w) => keepAdult || !is18.work(w)).map((w) => ({ id: w.id, title: w.title, image: w.coverImage })),
      illustrations: illustrations.filter((i) => keepAdult || !is18.illustration(i)).map((i) => ({ id: i.id, title: i.title, image: i.image })),
    };
  }

  async enter(accountId: string, contestId: string, dto: EnterContestRequest): Promise<ContestEntryCreated> {
    const c = await this.find(contestId);
    if (!isOpen(c)) throw new BadRequestException('Ce concours est clôturé.');
    if (!!dto.workId === !!dto.illustrationId) throw new BadRequestException('Choisissez une œuvre ou une illustration.');
    // The submission must be the caller's own and public. Unknown and not-yours answer the same 404.
    const owned = dto.workId
      ? await this.prisma.work.findFirst({
          where: { id: dto.workId, ...PUBLIC_CONTENT, creators: { some: { accountId, retiredAt: null } } },
          select: { id: true },
        })
      : await this.prisma.illustration.findFirst({
          where: { id: dto.illustrationId, artistId: accountId, ...PUBLIC_CONTENT },
          select: { id: true },
        });
    if (!owned) throw new NotFoundException('Cette participation est introuvable.');
    // CS-11: entering a shared work binds the whole group, never one co-author alone.
    if (dto.workId && !(await rightsAllow(this.prisma, dto.workId, 'concours'))) throw new ConflictException(CONTEST_RIGHTS_REFUSED);
    if (await wasWithdrawn(this.prisma, contestId, dto)) throw new ConflictException(WITHDRAWN_REFUSED);
    let row;
    try {
      row = await this.prisma.contestEntry.create({
        data: { contestId, participantId: accountId, workId: dto.workId ?? null, illustrationId: dto.illustrationId ?? null },
        select: { id: true, contestId: true, createdAt: true },
      });
    } catch (e) {
      if (isP2002(e)) throw new ConflictException('Vous participez déjà à ce concours, ou cette œuvre y est déjà présentée.');
      throw e;
    }
    try {
      await this.notifications.create({ recipientId: accountId, type: 'contest', refId: contestId, message: `Votre participation à « ${c.title} » a bien été reçue.` });
    } catch {
      /* best-effort: the entry is saved */
    }
    return { id: row.id, contestId: row.contestId, createdAt: row.createdAt.toISOString() };
  }

  async entries(contestId: string, viewerId: string | undefined, identityDegraded: boolean, cursor?: string, limit?: number): Promise<ContestEntriesResponse> {
    const c = await this.find(contestId);
    const hidden = viewerId ? await this.blocks.hiddenAuthorIds(viewerId) : new Set<string>();
    const n = take(limit);
    const results = !!c.resultsPublishedAt;
    const rows = await this.prisma.contestEntry.findMany({
      where: { contestId, ...this.visible(), ...(hidden.size ? { participantId: { notIn: [...hidden] } } : {}) },
      orderBy: results ? [{ rank: { sort: 'asc', nulls: 'last' } }, { id: 'desc' }] : [{ id: 'desc' }],
      take: n + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true, rank: true, participantId: true, workId: true,
        participant: { select: { id: true, displayName: true, profileSlug: true, avatar: true, deletedAt: true } },
        work: { select: { id: true, slug: true, title: true, coverImage: true, likeCount: true, audienceRating: true } },
        illustration: { select: { id: true, title: true, image: true, likeCount: true, genres: true } },
      },
    });
    const more = rows.length > n;
    let page = rows.slice(0, n);
    // 18+ gate: a known minor simply does not see those entries; a degraded identity is a 503.
    const is18 = (r: (typeof page)[number]) => (r.work ? isWork18Plus(r.work.audienceRating) : hasPlus18Genre(r.illustration?.genres ?? []));
    if (page.some(is18)) {
      try {
        await this.ageGate.assertMayView18Plus(viewerId, identityDegraded);
      } catch (e) {
        if (!(e instanceof ForbiddenException)) throw e;
        page = page.filter((r) => !is18(r));
      }
    }
    const ids = page.map((r) => r.id);
    const [tally, mine] = c.publicVoting
      ? await Promise.all([
          this.prisma.contestVote.groupBy({ by: ['entryId'], where: { entryId: { in: ids }, voter: { deletedAt: null } }, _count: { _all: true } }),
          viewerId ? this.prisma.contestVote.findMany({ where: { entryId: { in: ids }, voterId: viewerId }, select: { entryId: true } }) : [],
        ])
      : [[], []];
    const votes = new Map(tally.map((t) => [t.entryId, t._count._all]));
    const voted = new Set(mine.map((m) => m.entryId));
    // The works of erased participants' entries the viewer co-authors (live, current): the viewer acts for those entries.
    const orphans = viewerId ? [...new Set(page.filter((r) => r.participant.deletedAt && r.workId).map((r) => r.workId!))] : [];
    const coAuthored = new Set(
      orphans.length
        ? (await this.prisma.workCreator.findMany({ where: { accountId: viewerId, retiredAt: null, workId: { in: orphans } }, select: { workId: true } })).map((w) => w.workId)
        : [],
    );
    const items: ContestEntryItem[] = page.map((r) => {
      const w = r.work;
      const i = r.illustration;
      const own = r.participantId === viewerId || (!!r.participant.deletedAt && coAuthored.has(r.workId!));
      return {
        id: r.id,
        participant: entrant(r.participant),
        submission: w
          ? { type: 'work', id: w.id, title: w.title, image: w.coverImage, href: `/oeuvre/${w.slug}`, likes: w.likeCount }
          : { type: 'illustration', id: i!.id, title: i!.title, image: i!.image, href: `/illustration/${i!.id}`, likes: i!.likeCount },
        votes: c.publicVoting ? (votes.get(r.id) ?? 0) : null,
        hasVoted: voted.has(r.id),
        isOwn: own,
        canWithdraw: !results && own,
        rank: results ? r.rank : null,
      };
    });
    return { items, nextCursor: more ? rows[n - 1].id : null };
  }

  async vote(voterId: string, contestId: string, entryId: string): Promise<void> {
    const c = await this.find(contestId);
    const entry = await this.prisma.contestEntry.findFirst({
      where: { id: entryId, contestId, ...this.visible() },
      select: { id: true, participantId: true, work: { select: { audienceRating: true } }, illustration: { select: { genres: true } } },
    });
    // MC-10: a blocked pair gets the same neutral 404 as an unknown entry.
    const notFound = new NotFoundException('Cette participation est introuvable.');
    if (!entry || (await this.blocks.isBlockedPair(voterId, entry.participantId))) throw notFound;
    // Own = an entry the voter acts for (a kept entry of their work included).
    if (await this.prisma.contestEntry.count({ where: { id: entryId, ...actsFor(voterId) } })) throw new ForbiddenException('Vous ne pouvez pas voter pour votre propre participation.');
    assertVotingOpen(c);
    if (entry.work ? isWork18Plus(entry.work.audienceRating) : hasPlus18Genre(entry.illustration?.genres ?? [])) {
      await this.ageGate.assertMayView18Plus(voterId);
    }
    try {
      await this.prisma.contestVote.create({ data: { entryId, voterId } });
    } catch (e) {
      if (isP2003(e)) throw notFound; // withdrawn meanwhile
      if (!isP2002(e)) throw e; // already voted: idempotent
    }
  }

  async unvote(voterId: string, contestId: string, entryId: string): Promise<void> {
    assertVotingOpen(await this.find(contestId));
    await this.prisma.contestVote.deleteMany({ where: { entryId, voterId, entry: { contestId } } }); // idempotent
  }

  /**
   * AD-9 (owner 2026-12-15): a participant withdraws their entry, one staff added in their name included, until the
   * results are published (from then on the ranking is a public record). A closed contest still being judged may be
   * left. The entry of an erased participant stays in its contest (F-14): a remaining live co-author of its work may
   * withdraw it, staff may disqualify it. The entry goes with its votes, jury scores and comments (cascade), recorded in
   * the contest audit, and the organizer is told (a platform contest has none: the audit is the staff's trace).
   * Unknown and not-yours: same 404.
   */
  async withdraw(accountId: string, contestId: string, entryId: string): Promise<void> {
    const c = await this.find(contestId);
    // Accepted entries only: a disqualified one is never deleted (it could then be entered again).
    const e = await this.prisma.contestEntry.findFirst({
      where: { id: entryId, contestId, accepted: true, ...actsFor(accountId) },
      select: { id: true, workId: true, illustrationId: true, ...ENTRY_AUDIENCE, work: { select: { title: true, ...ENTRY_AUDIENCE.work.select } }, illustration: { select: { title: true } } },
    });
    const notFound = new NotFoundException('Cette participation est introuvable.');
    if (!e) throw notFound;
    const published = new ConflictException('Les résultats sont publiés : la participation ne peut plus être retirée.');
    if (c.resultsPublishedAt) throw published;
    const outcome = await this.prisma.$transaction(async (tx) => {
      // The contest row first, the lock the results publication takes too: the two never interleave. NO KEY UPDATE, not
      // UPDATE: the jury's writes hold an entry row and then insert an audit row (KEY SHARE on the contest); UPDATE
      // would wait on them while they wait on our delete of that entry, a deadlock.
      const [locked] = await tx.$queryRaw<{ resultsPublishedAt: Date | null }[]>`SELECT "resultsPublishedAt" FROM "Contest" WHERE "id" = ${contestId}::uuid FOR NO KEY UPDATE`;
      if (locked?.resultsPublishedAt) return 'published';
      const { count } = await tx.contestEntry.deleteMany({ where: { id: entryId, contestId, accepted: true } });
      if (!count) return 'gone'; // withdrawn (or disqualified) meanwhile
      await tx.contestEntryAudit.create({ data: { contestId, entryId, actorId: accountId, action: 'withdraw', detail: { workId: e.workId, illustrationId: e.illustrationId } } });
      return 'done';
    });
    if (outcome === 'published') throw published;
    if (outcome === 'gone') throw notFound;
    const title = (e.work ?? e.illustration)!.title;
    // After commit, best-effort: the organizer, and (a kept entry, owner 2026-12-15) its other live co-authors.
    if (c.organizerId && c.organizerId !== accountId) {
      try {
        await this.notifications.create({
          recipientId: c.organizerId, type: 'contest', refId: contestId,
          message: `Une participation a été retirée du concours « ${c.title} » : « ${title} ».`,
        });
      } catch {
        /* best-effort: the withdrawal is recorded */
      }
    }
    const others = entryAudience(e).filter((r) => r !== accountId);
    if (!others.length) return;
    const who = (await this.prisma.account.findUnique({ where: { id: accountId }, select: { displayName: true } }))?.displayName ?? 'Un membre';
    for (const r of others) {
      try {
        await this.queue.enqueue(
          'notifications-fanout', 'contest',
          { recipientId: r, type: 'contest', refId: contestId, sourceUserId: accountId, message: `${who} a retiré « ${title} » du concours « ${c.title} ».` },
          { idempotencyKey: `contest-withdraw-${entryId}-${r}` },
        );
      } catch {
        this.logger.warn(`Withdrawal notice not queued for contest ${contestId}`); // no recipient data in the log
      }
    }
  }

  /** Owner-scoped (`actsFor`: the co-authors of an erased participant's entry read it too, they are told of its comments).
   *  Internal reviewer notes (`visibleToApplicant: false`) are never selected. */
  async feedback(accountId: string, contestId: string, entryId: string): Promise<ContestEntryFeedback> {
    const c = await this.find(contestId);
    const e = await this.prisma.contestEntry.findFirst({
      where: { id: entryId, contestId, ...actsFor(accountId) },
      select: {
        rank: true, scores: true,
        comments: { where: { visibleToApplicant: true }, orderBy: { id: 'asc' }, take: 100, select: { id: true, body: true, createdAt: true } },
      },
    });
    if (!e) throw new NotFoundException('Cette participation est introuvable.');
    const out = !!c.resultsPublishedAt;
    return {
      comments: e.comments.map((m) => ({ id: m.id, body: m.body, createdAt: m.createdAt.toISOString() })),
      resultsPublished: out,
      rank: out ? e.rank : null,
      scores: out ? (e.scores as Record<string, number> | null) : null,
    };
  }

  /** Public-read filter for an entry: accepted, published submission. An erased participant's entry stays (owner
   *  2026-12-15, like their published work), served under « Utilisateur supprimé » (`entrant`). */
  private visible(): Prisma.ContestEntryWhereInput {
    return {
      accepted: true,
      OR: [{ work: PUBLIC_CONTENT }, { illustration: PUBLIC_CONTENT }],
    };
  }

  private async find(id: string) {
    const c = await this.prisma.contest.findFirst({ where: { id, publishedAt: { not: null } } }); // drafts are 404
    if (!c) throw new NotFoundException('Ce concours est introuvable.');
    return c;
  }

  /** True when this viewer may not see 18+ entries (known minor or unreadable identity). */
  private async hidesAdult(viewerId: string | undefined, identityDegraded = false): Promise<boolean> {
    if (identityDegraded) return true;
    if (!viewerId) return false;
    try {
      await this.ageGate.assertMayView18Plus(viewerId);
      return false;
    } catch {
      return true;
    }
  }

  private async entryCounts(ids: string[], hideAdult = false): Promise<Map<string, number>> {
    if (!ids.length) return new Map();
    const notAdult: Prisma.ContestEntryWhereInput = hideAdult
      ? { NOT: { OR: [{ work: { audienceRating: '18+' } }, { illustration: { genres: { hasSome: PLUS18_GENRE_LABELS } } }] } }
      : {};
    const rows = await this.prisma.contestEntry.groupBy({ by: ['contestId'], where: { AND: [{ contestId: { in: ids }, ...this.visible() }, notAdult] }, _count: { _all: true } });
    return new Map(rows.map((r) => [r.contestId, r._count._all]));
  }
}
