import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  CONTEST_PAGE_SIZE,
  hasPlus18Genre,
  isWork18Plus,
  resolveGenre,
  type CommentEntryRequest,
  type ContestBrief,
  type ContestRankingResponse,
  type DecideEntryRequest,
  type OrganizerContestDto,
  type OrganizerContestState,
  type OrganizerContestsResponse,
  type OrganizerEntriesResponse,
  type RankingRequest,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { BlocksService } from '../blocks/blocks.service';
import { AgeGateService } from '../age-gate/age-gate.service';
import { PUBLIC_CONTENT } from '../moderation/visibility';
import { CONTEST_RESULTS_JOB, contestResultsJobId } from './contest-results-job';

/**
 * Who is acting, and whose contests they may touch. An editor organizes their own (`organizerId` = their
 * account); AD-9's staff routes pass `organizerId: null` for the platform's own contests. Every query
 * carries `organizerId` in its `where`, so a contest that is not yours is the same 404 as an unknown one.
 */
export interface ContestActor {
  accountId: string;
  organizerId: string | null;
}

const COMMENT_MAX = 2000;
const isOpen = (c: { active: boolean; endsAt: Date | null }) => c.active && (!c.endsAt || c.endsAt > new Date());
const RANKING_MAX = 500; // ponytail: one capped read, a contest past this many entries pages the leaderboard
export const bad = (m: string) => new BadRequestException(m);

export type Row = Prisma.ContestGetPayload<object>;

function stateOf(c: Row): OrganizerContestState {
  if (!c.publishedAt) return 'draft';
  if (c.resultsPublishedAt) return 'results';
  return isOpen(c) ? 'live' : 'closed';
}

export const toDto = (c: Row, entryCount: number): OrganizerContestDto => ({
  id: c.id, title: c.title, theme: c.theme ?? '', description: c.description, rules: c.rules,
  contentTypes: c.contentTypes as ContestBrief['contentTypes'], lengthTypes: c.lengthTypes as ContestBrief['lengthTypes'], genres: c.genres, level: c.level as ContestBrief['level'],
  participation: c.participation as ContestBrief['participation'], maxTeamSize: c.maxTeamSize,
  startAt: c.startAt?.toISOString() ?? null, deadline: c.endsAt!.toISOString(), resultsAt: c.resultsAt?.toISOString() ?? null,
  winnerCount: c.winnerCount, prizes: c.prizes, judgingCriteria: c.judgingCriteria, scoreScale: c.scoreScale, publicVoting: c.publicVoting, publicWeight: c.publicWeight,
  state: stateOf(c), publishedAt: c.publishedAt?.toISOString() ?? null, resultsPublishedAt: c.resultsPublishedAt?.toISOString() ?? null, entryCount,
});

/** Brief to columns, validated. Enum shapes are checked by the DTO; the cross-field rules live here. */
function columns(b: ContestBrief, requireFutureDeadline: boolean) {
  const title = b.title.trim();
  const theme = b.theme.trim();
  if (!title || !theme) throw bad('Le titre et le thème sont obligatoires.');
  if (!b.contentTypes.length) throw bad('Choisissez au moins un type de contenu.');
  const prizes = b.prizes.map((p) => p.trim()).filter(Boolean);
  if (!prizes.length) throw bad('Ajoutez au moins une récompense.');
  if (b.winnerCount < 1) throw bad('Il faut au moins une personne gagnante.');
  const publicWeight = b.publicWeight ?? 0;
  if (!Number.isInteger(publicWeight) || publicWeight < 0 || publicWeight > 100) throw bad('La part du vote public doit être comprise entre 0 et 100.');
  if (b.participation !== 'teams' && b.maxTeamSize != null) throw bad("La taille d'équipe n'a de sens que pour la participation en équipe.");
  const genres = b.genres.map((g) => resolveGenre(g));
  if (genres.some((g) => !g)) throw bad('Genre inconnu.');
  const deadline = new Date(b.deadline);
  const startAt = b.startAt ? new Date(b.startAt) : null;
  const resultsAt = b.resultsAt ? new Date(b.resultsAt) : null;
  if (requireFutureDeadline && deadline <= new Date()) throw bad('La date limite doit être dans le futur.');
  if ((startAt && startAt > deadline) || (resultsAt && resultsAt < deadline)) throw bad("Les dates doivent respecter l'ordre début, date limite, résultats.");
  return {
    title, theme, description: b.description?.trim() || null, rules: b.rules?.trim() || null,
    contentTypes: b.contentTypes, lengthTypes: b.lengthTypes, genres: genres as string[], level: b.level, participation: b.participation,
    maxTeamSize: b.maxTeamSize, startAt, endsAt: deadline, resultsAt, winnerCount: b.winnerCount, prizes,
    judgingCriteria: b.judgingCriteria.map((c) => c.trim()).filter(Boolean), scoreScale: b.scoreScale, publicVoting: b.publicVoting, publicWeight: b.publicVoting ? publicWeight : 0,
  };
}

/**
 * PE-6: organizing a contest. Drafts first (404 to the public), explicit publication, then the organizer
 * manages entries: accept or reject, scores, comments, ranking, and a final results publication. Every
 * decision lands in `ContestEntryAudit` (who, when) and entrants are told through the fan-out queue.
 * Reusable by AD-9 (platform contests): the actor decides whose contests a call can reach.
 */
@Injectable()
export class ContestOrganizerService {
  private readonly logger = new Logger(ContestOrganizerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    private readonly blocks: BlocksService,
    private readonly ageGate: AgeGateService,
  ) {}

  async list(a: ContestActor, cursor?: string): Promise<OrganizerContestsResponse> {
    const rows = await this.prisma.contest.findMany({
      where: { organizerId: a.organizerId },
      orderBy: { id: 'desc' },
      take: CONTEST_PAGE_SIZE + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, CONTEST_PAGE_SIZE);
    const counts = await this.counts(page.map((c) => c.id));
    return { items: page.map((c) => toDto(c, counts.get(c.id) ?? 0)), nextCursor: rows.length > CONTEST_PAGE_SIZE ? page[page.length - 1].id : null };
  }

  async get(a: ContestActor, id: string): Promise<OrganizerContestDto> {
    const c = await this.owned(a, id);
    return toDto(c, (await this.counts([id])).get(id) ?? 0);
  }

  async create(a: ContestActor, b: ContestBrief): Promise<OrganizerContestDto> {
    const data = columns(b, true);
    // category/subtitle/ctaLabel/href are the home banner's fields (PUB-7); the link needs the id, so it is set in the same transaction.
    const row = await this.prisma.$transaction(async (tx) => {
      const c = await tx.contest.create({
        data: { ...data, category: 'CONCOURS', subtitle: data.theme, ctaLabel: 'Participer', href: '', organizerId: a.organizerId, publishedAt: null },
      });
      await tx.contestEntryAudit.create({ data: { contestId: c.id, actorId: a.accountId, action: 'create' } });
      return tx.contest.update({ where: { id: c.id }, data: { href: `/concours/${c.id}` } });
    });
    return toDto(row, 0);
  }

  async update(a: ContestActor, id: string, b: ContestBrief): Promise<OrganizerContestDto> {
    const c = await this.owned(a, id);
    if (c.resultsPublishedAt) throw new ConflictException('Les résultats sont publiés : le concours ne peut plus changer.');
    const next = columns(b, !c.publishedAt);
    if (c.publishedAt) {
      // A live contest is a promise to entrants: only text and a later deadline may change, never the terms.
      const same = (Object.keys(next) as (keyof typeof next)[])
        .filter((k) => k !== 'description' && k !== 'rules' && k !== 'endsAt')
        .every((k) => JSON.stringify(next[k]) === JSON.stringify((c as Record<string, unknown>)[k]));
      if (!same || (c.endsAt && next.endsAt < c.endsAt)) {
        throw new ConflictException('Après publication, seuls la description, le règlement et une date limite plus tardive sont modifiables.');
      }
    }
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.contestEntryAudit.create({ data: { contestId: id, actorId: a.accountId, action: 'update' } });
      return tx.contest.update({ where: { id }, data: next });
    });
    return toDto(row, (await this.counts([id])).get(id) ?? 0);
  }

  async publish(a: ContestActor, id: string): Promise<OrganizerContestDto> {
    const c = await this.owned(a, id);
    if (c.publishedAt) throw new ConflictException('Ce concours est déjà publié.');
    if (!c.endsAt || c.endsAt <= new Date()) throw bad('La date limite doit être dans le futur.');
    if (!c.prizes.length || !c.contentTypes.length) throw bad('Le concours est incomplet.');
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.contestEntryAudit.create({ data: { contestId: id, actorId: a.accountId, action: 'publish' } });
      return tx.contest.update({ where: { id }, data: { publishedAt: new Date() } });
    });
    return toDto(row, 0);
  }

  /** AD-9: freeze entries now (the deadline becomes this instant). The owning editor is told when someone else closed it. */
  async close(a: ContestActor, id: string): Promise<void> {
    const c = await this.openForDecisions(a, id);
    if (!isOpen(c)) throw new ConflictException('Ce concours est déjà clôturé.');
    await this.prisma.$transaction(async (tx) => {
      await tx.contest.update({ where: { id }, data: { endsAt: new Date() } });
      await tx.contestEntryAudit.create({ data: { contestId: id, actorId: a.accountId, action: 'close' } });
    });
    if (c.organizerId && c.organizerId !== a.accountId) await this.notify(c.organizerId, id, `Votre concours « ${c.title} » a été clôturé par l'équipe.`, `close-${id}`);
  }

  async entries(a: ContestActor, id: string, q: { cursor?: string; type?: string; accepted?: string }, identityDegraded = false): Promise<OrganizerEntriesResponse> {
    await this.owned(a, id);
    // The contest's declared content types, as entry filters (the level is the contest's, entries carry none).
    const type: Prisma.ContestEntryWhereInput =
      q.type === 'manga' ? { work: { format: { in: ['Manga', 'One-shot'] } } }
        : q.type === 'roman' ? { work: { format: 'Roman' } }
          : q.type === 'illustration' ? { OR: [{ illustrationId: { not: null } }, { work: { format: 'Illustration(s)' } }] }
            : {};
    const rows = await this.prisma.contestEntry.findMany({
      where: {
        contestId: id, AND: [type, await this.visible(a)],
        ...(q.accepted === 'true' ? { accepted: true } : q.accepted === 'false' ? { accepted: false } : {}),
      },
      orderBy: { id: 'desc' },
      take: CONTEST_PAGE_SIZE + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      select: {
        id: true, accepted: true, rank: true, scores: true, createdAt: true,
        participant: { select: { id: true, displayName: true, profileSlug: true, deletedAt: true } },
        work: { select: { id: true, slug: true, title: true, audienceRating: true } },
        illustration: { select: { id: true, title: true, genres: true } },
        juryScores: { where: { reviewerId: a.accountId }, select: { criterion: true, value: true } },
        comments: { orderBy: { id: 'asc' }, take: 50, select: { id: true, body: true, visibleToApplicant: true, createdAt: true } },
      },
    });
    const more = rows.length > CONTEST_PAGE_SIZE;
    let page = rows.slice(0, CONTEST_PAGE_SIZE);
    // DR-10: a known minor (or an unreadable identity) never sees 18+ entries.
    const is18 = (r: (typeof page)[number]) => (r.work ? isWork18Plus(r.work.audienceRating) : hasPlus18Genre(r.illustration?.genres ?? []));
    if (page.some(is18)) {
      try {
        await this.ageGate.assertMayView18Plus(a.accountId, identityDegraded);
      } catch (e) {
        if (!(e instanceof ForbiddenException)) throw e;
        page = page.filter((r) => !is18(r));
      }
    }
    return {
      items: page.map((r) => ({
        id: r.id,
        participant: { id: r.participant.id, name: r.participant.displayName, slug: r.participant.profileSlug },
        submission: r.work
          ? { type: 'work', id: r.work.id, title: r.work.title, href: `/oeuvre/${r.work.slug}` }
          : { type: 'illustration', id: r.illustration!.id, title: r.illustration!.title, href: `/illustration/${r.illustration!.id}` },
        accepted: r.accepted, rank: r.rank, scores: r.scores as Record<string, number> | null,
        myScores: r.juryScores.length ? Object.fromEntries(r.juryScores.map((j) => [j.criterion, j.value])) : null,
        comments: r.comments.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() })),
        createdAt: r.createdAt.toISOString(),
      })),
      nextCursor: more ? rows[CONTEST_PAGE_SIZE - 1].id : null,
    };
  }

  async decide(a: ContestActor, id: string, entryId: string, dto: DecideEntryRequest): Promise<void> {
    const c = await this.openForDecisions(a, id);
    const e = await this.entry(a, id, entryId);
    const data: Prisma.ContestEntryUpdateInput = {};
    if (dto.scores) this.validateScores(c, dto.scores);
    const reason = dto.reason?.trim();
    if (dto.accepted !== undefined) {
      // Disqualifying someone else's contest entry is a consequential decision: it carries a reason, recorded in the audit.
      if (!dto.accepted && c.organizerId !== a.accountId && !reason) throw bad('Indiquez le motif de la disqualification.');
      data.accepted = dto.accepted;
      if (!dto.accepted) data.rank = null; // a rejected entry cannot stay on the podium
    }
    if (!dto.scores && !Object.keys(data).length) throw bad('Rien à modifier.');
    await this.prisma.$transaction(async (tx) => {
      if (dto.scores) await this.writeScores(tx, entryId, a.accountId, dto.scores);
      if (Object.keys(data).length) await tx.contestEntry.update({ where: { id: entryId }, data });
      await tx.contestEntryAudit.create({
        data: { contestId: id, entryId, actorId: a.accountId, action: dto.accepted === undefined ? 'score' : dto.accepted ? 'accept' : 'reject', detail: { ...(dto.scores ? { scores: dto.scores } : {}), ...(reason ? { reason } : {}) } },
      });
    });
    if (dto.accepted !== undefined) {
      await this.notify(e.participantId, id, dto.accepted ? `Votre participation à « ${c.title} » a été acceptée.` : `Votre participation à « ${c.title} » n'a pas été retenue.`, `decision-${entryId}-${dto.accepted ? 'accept' : 'reject'}`);
    }
  }

  /** AD-9: upserts THIS reviewer's scores (one row per reviewer, entry and criterion) and refreshes the jury mean. */
  async score(a: ContestActor, id: string, entryId: string, scores: Record<string, number>): Promise<void> {
    await this.decide(a, id, entryId, { scores });
  }

  private validateScores(c: Row, scores: Record<string, number>) {
    for (const [k, v] of Object.entries(scores)) {
      if (!c.judgingCriteria.includes(k)) throw bad(`Critère inconnu : ${k}.`);
      if (!Number.isInteger(v) || v < 0 || v > c.scoreScale) throw bad(`La note doit être un entier compris entre 0 et ${c.scoreScale}.`);
    }
  }

  /** The per-reviewer rows are the truth; `ContestEntry.scores` (what PUB-7 shows) is their mean per criterion, refreshed in the same transaction. */
  private async writeScores(tx: Prisma.TransactionClient, entryId: string, reviewerId: string, scores: Record<string, number>) {
    for (const [criterion, value] of Object.entries(scores)) {
      await tx.contestEntryScore.upsert({ where: { entryId_reviewerId_criterion: { entryId, reviewerId, criterion } }, create: { entryId, reviewerId, criterion, value }, update: { value } });
    }
    const all = await tx.contestEntryScore.findMany({ where: { entryId }, select: { criterion: true, value: true } });
    const sums = new Map<string, { sum: number; n: number }>();
    for (const r of all) sums.set(r.criterion, { sum: (sums.get(r.criterion)?.sum ?? 0) + r.value, n: (sums.get(r.criterion)?.n ?? 0) + 1 });
    await tx.contestEntry.update({ where: { id: entryId }, data: { scores: Object.fromEntries([...sums].map(([k, v]) => [k, Math.round((v.sum / v.n) * 10) / 10])) } });
  }

  /**
   * AD-9: the live leaderboard. Jury = mean per criterion, as a percentage of the maximum; public = votes against the
   * most-voted entry; blended with the contest's weighting when public voting is on. Stable tiebreak: oldest entry first.
   * Winners are then designated from it through `setRanking`.
   */
  async leaderboard(a: ContestActor, id: string): Promise<ContestRankingResponse> {
    const c = await this.owned(a, id);
    const entries = await this.prisma.contestEntry.findMany({
      where: { contestId: id, accepted: true, ...(await this.visible(a)) },
      orderBy: { id: 'asc' }, take: RANKING_MAX,
      select: { id: true, rank: true, participant: { select: { id: true, displayName: true } }, work: { select: { title: true } }, illustration: { select: { title: true } } },
    });
    const ids = entries.map((e) => e.id);
    const [avgs, votes] = ids.length
      ? await Promise.all([
          this.prisma.contestEntryScore.groupBy({ by: ['entryId', 'criterion'], where: { entryId: { in: ids } }, _avg: { value: true } }),
          this.prisma.contestVote.groupBy({ by: ['entryId'], where: { entryId: { in: ids } }, _count: { _all: true } }),
        ])
      : [[], []];
    const total = new Map<string, number>();
    for (const r of avgs) if (c.judgingCriteria.includes(r.criterion)) total.set(r.entryId, (total.get(r.entryId) ?? 0) + (r._avg.value ?? 0));
    const tally = new Map(votes.map((v) => [v.entryId, v._count._all]));
    const maxVotes = Math.max(0, ...tally.values());
    const max = Math.max(1, c.judgingCriteria.length * c.scoreScale);
    const w = c.publicVoting ? c.publicWeight / 100 : 0;
    const round = (n: number) => Math.round(n * 10) / 10;
    const items = entries.map((e) => {
      const jury = ((total.get(e.id) ?? 0) / max) * 100;
      const pub = maxVotes ? ((tally.get(e.id) ?? 0) / maxVotes) * 100 : 0;
      return {
        entryId: e.id, participant: { id: e.participant.id, name: e.participant.displayName }, title: (e.work ?? e.illustration)?.title ?? '',
        juryScore: round(jury), publicVotes: tally.get(e.id) ?? 0, score: round((1 - w) * jury + w * pub), rank: e.rank,
      };
    });
    items.sort((x, y) => y.score - x.score || (x.entryId < y.entryId ? -1 : 1)); // UUIDv7 ids order by creation
    return { items, publicWeight: c.publicWeight, publicVoting: c.publicVoting, winnerCount: c.winnerCount };
  }

  async comment(a: ContestActor, id: string, entryId: string, dto: CommentEntryRequest): Promise<void> {
    const c = await this.openForDecisions(a, id);
    const e = await this.entry(a, id, entryId);
    const body = dto.body.trim();
    if (!body || body.length > COMMENT_MAX) throw bad(`Le commentaire doit faire entre 1 et ${COMMENT_MAX} caractères.`);
    const created = await this.prisma.$transaction(async (tx) => {
      const m = await tx.contestEntryComment.create({ data: { entryId, body, visibleToApplicant: dto.visibleToApplicant } });
      await tx.contestEntryAudit.create({ data: { contestId: id, entryId, actorId: a.accountId, action: 'comment', detail: { commentId: m.id, visibleToApplicant: dto.visibleToApplicant } } });
      return m;
    });
    // Internal notes stay internal: only a comment the entrant may read is announced to them.
    if (dto.visibleToApplicant) await this.notify(e.participantId, id, `Nouveau commentaire sur votre participation à « ${c.title} ».`, `comment-${created.id}`);
  }

  /** Changes only the ranks it is given (`null` clears one); every other entry keeps its rank, so a filtered or paged client cannot wipe the rest. */
  async setRanking(a: ContestActor, id: string, dto: RankingRequest): Promise<void> {
    const c = await this.owned(a, id);
    if (c.resultsPublishedAt) throw new ConflictException('Les résultats sont publiés : le classement est définitif.');
    const ids = dto.ranks.map((r) => r.entryId);
    if (new Set(ids).size !== ids.length) throw bad('Chaque participation ne peut apparaître qu’une fois.');
    if (dto.ranks.some((r) => r.rank !== null && (!Number.isInteger(r.rank) || r.rank < 1))) throw bad('Les rangs commencent à 1.');
    if (ids.length) {
      const ok = await this.prisma.contestEntry.count({ where: { id: { in: ids }, contestId: id, accepted: true, ...(await this.visible(a)) } });
      if (ok !== ids.length) throw new NotFoundException('Participation introuvable.');
    }
    // Fast, friendly pre-check across the whole contest. The guarantee is the partial unique index
    // (contestId, rank): a concurrent save that slips past this check fails with P2002 below.
    const current = await this.prisma.contestEntry.findMany({ where: { contestId: id, rank: { not: null }, id: { notIn: ids } }, select: { rank: true } });
    const taken = [...current.map((e) => e.rank), ...dto.ranks.map((r) => r.rank)].filter((r) => r !== null);
    if (new Set(taken).size !== taken.length) throw bad('Chaque rang ne peut être attribué qu’une fois.');
    try {
      await this.prisma.$transaction(async (tx) => {
        // Two-phase so a swap of two ranks never trips the unique index mid-way.
        for (const r of dto.ranks) await tx.contestEntry.update({ where: { id: r.entryId }, data: { rank: null } });
        for (const r of dto.ranks) if (r.rank !== null) await tx.contestEntry.update({ where: { id: r.entryId }, data: { rank: r.rank } });
        await tx.contestEntryAudit.create({ data: { contestId: id, actorId: a.accountId, action: 'ranking', detail: { ranks: dto.ranks } } });
      });
    } catch (e) {
      if (typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002') throw new ConflictException('Ce rang vient d’être attribué à une autre participation. Rechargez la page.');
      throw e;
    }
  }

  /** Explicit and final: from here ranking and scores are public (PUB-7) and nothing about entries changes. */
  async publishResults(a: ContestActor, id: string): Promise<void> {
    const c = await this.owned(a, id);
    if (c.resultsPublishedAt) throw new ConflictException('Les résultats sont déjà publiés.');
    if (!c.publishedAt || isOpen(c)) throw bad('Les résultats se publient une fois le concours terminé.');
    if (!(await this.prisma.contestEntry.count({ where: { contestId: id, accepted: true, rank: { not: null }, ...(await this.visible(a)) } }))) {
      throw bad("Classez au moins une participation avant de publier les résultats.");
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.contest.update({ where: { id }, data: { resultsPublishedAt: new Date() } });
      await tx.contestEntryAudit.create({ data: { contestId: id, actorId: a.accountId, action: 'results' } });
    });
    // After the commit, so the worker always sees published results. If this enqueue is lost (Redis down, crash),
    // `resultsAnnouncedAt` stays null and the nightly maintenance sweep re-enqueues it: the fan-out is never lost.
    try {
      await this.queue.enqueue('notifications-fanout', CONTEST_RESULTS_JOB, { contestId: id }, { idempotencyKey: contestResultsJobId(id) });
    } catch {
      this.logger.warn(`Results fan-out enqueue failed for contest ${id}; the sweep will retry`);
    }
  }

  private async owned(a: ContestActor, id: string): Promise<Row> {
    const c = await this.prisma.contest.findFirst({ where: { id, organizerId: a.organizerId } });
    if (!c) throw new NotFoundException('Ce concours est introuvable.');
    return c;
  }

  /** Decisions on entries need a published contest and are frozen once results are out. */
  private async openForDecisions(a: ContestActor, id: string): Promise<Row> {
    const c = await this.owned(a, id);
    if (!c.publishedAt) throw new ConflictException("Ce concours n'est pas encore publié.");
    if (c.resultsPublishedAt) throw new ConflictException('Les résultats sont publiés : les décisions sont définitives.');
    return c;
  }

  /** An entry the organizer may act on: the same visibility gates as the list (hidden, blocked, 18+ and deleted ones are 404). */
  private async entry(a: ContestActor, contestId: string, entryId: string, identityDegraded = false) {
    const e = await this.prisma.contestEntry.findFirst({
      where: { id: entryId, contestId, ...(await this.visible(a)) },
      select: { id: true, participantId: true, work: { select: { audienceRating: true } }, illustration: { select: { genres: true } } },
    });
    if (!e) throw new NotFoundException('Participation introuvable.');
    if (e.work ? isWork18Plus(e.work.audienceRating) : hasPlus18Genre(e.illustration?.genres ?? [])) {
      try {
        await this.ageGate.assertMayView18Plus(a.accountId, identityDegraded);
      } catch (err) {
        if (err instanceof ForbiddenException) throw new NotFoundException('Participation introuvable.');
        throw err;
      }
    }
    return e;
  }

  /** The visibility fragment of an entry for this organizer (PUBLIC_CONTENT, live participant, MC-10 blocks). */
  private async visible(a: ContestActor): Promise<Prisma.ContestEntryWhereInput> {
    const hidden = await this.blocks.hiddenAuthorIds(a.accountId);
    return {
      participant: { deletedAt: null },
      OR: [{ work: PUBLIC_CONTENT }, { illustration: PUBLIC_CONTENT }],
      ...(hidden.size ? { participantId: { notIn: [...hidden] } } : {}),
    };
  }

  private async notify(recipientId: string, contestId: string, message: string, key: string) {
    try {
      await this.queue.enqueue('notifications-fanout', 'contest', { recipientId, type: 'contest', refId: contestId, message }, { idempotencyKey: `contest-${key}` });
    } catch {
      /* best-effort: the decision is already recorded */
    }
  }

  private async counts(ids: string[]): Promise<Map<string, number>> {
    if (!ids.length) return new Map();
    const rows = await this.prisma.contestEntry.groupBy({ by: ['contestId'], where: { contestId: { in: ids } }, _count: { _all: true } });
    return new Map(rows.map((r) => [r.contestId, r._count._all]));
  }
}
