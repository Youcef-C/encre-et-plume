import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  CONTEST_DESCRIPTION_MAX,
  CONTEST_PAGE_SIZE,
  CONTEST_REJECTION_MAX,
  CONTEST_RULES_MAX,
  hasPlus18Genre,
  isWork18Plus,
  resolveGenre,
  type CommentEntryRequest,
  type ContestBrief,
  type AddEntryRequest,
  type ContestRankingResponse,
  type ContestVotingRequest,
  type EntryScoresResponse,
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
import { CONTEST_CLOSED_JOB, CONTEST_RESULTS_JOB, contestResultsJobId } from './contest-results-job';
import { rightsAllow } from '../projects/rights';
import { CONTEST_RIGHTS_REFUSED, ENTRY_AUDIENCE, WITHDRAWN_REFUSED, entrant, entryAudience, wasWithdrawn } from '../contests/contests.service';
import { houseNameOf } from './publisher-house.service';
import { S3StorageService } from '../media/s3-storage.service';
import { richTextLength, sanitizeRichText } from '../richtext/richtext';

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
const RANKING_MAX = 500; // the leaderboard returns the best RANKING_MAX entries and says when it truncated
const round1 = (n: number) => Math.round(n * 10) / 10;
export const bad = (m: string) => new BadRequestException(m);

export type Row = Prisma.ContestGetPayload<object>;

function stateOf(c: Row): OrganizerContestState {
  if (!c.publishedAt) return c.submittedAt ? 'pending' : 'draft';
  if (c.resultsPublishedAt) return 'results';
  return isOpen(c) ? 'live' : 'closed';
}

export const toDto = (c: Row, entryCount: number): OrganizerContestDto => ({
  id: c.id, title: c.title, theme: c.theme ?? '', description: c.description, rules: c.rules,
  contentTypes: c.contentTypes as ContestBrief['contentTypes'], lengthTypes: c.lengthTypes as ContestBrief['lengthTypes'], genres: c.genres, level: c.level as ContestBrief['level'],
  participation: c.participation as ContestBrief['participation'], maxTeamSize: c.maxTeamSize,
  startAt: c.startAt?.toISOString() ?? null, deadline: c.endsAt!.toISOString(), resultsAt: c.resultsAt?.toISOString() ?? null,
  winnerCount: c.winnerCount, prizes: c.prizes, judgingCriteria: c.judgingCriteria, scoreScale: c.scoreScale, publicVoting: c.publicVoting, publicWeight: c.publicWeight,
  branded: !!c.branding, branding: c.branding,
  state: stateOf(c), submittedAt: c.submittedAt?.toISOString() ?? null, rejectionReason: c.rejectionReason, publishedAt: c.publishedAt?.toISOString() ?? null, resultsPublishedAt: c.resultsPublishedAt?.toISOString() ?? null, entryCount,
});

/** What going live needs, on submission, approval or a staff publication alike. */
function assertPublishable(c: Row) {
  if (!c.endsAt || c.endsAt <= new Date()) throw bad('La date limite doit être dans le futur.');
  if (!c.prizes.length || !c.contentTypes.length) throw bad('Le concours est incomplet.');
}

/** AD-8: a contest text is stored as sanitized HTML, capped on its visible text; an empty editor stores null. */
function richText(raw: string | null | undefined, mediaBase: string, max: number, tooLong: string): string | null {
  if (!raw?.trim()) return null;
  const html = sanitizeRichText(raw, { mediaBase });
  const length = richTextLength(html);
  if (length > max) throw bad(tooLong);
  return length || /<(img|div)\b/.test(html) ? html : null;
}

/** Brief to columns, validated. Enum shapes are checked by the DTO; the cross-field rules live here. */
function columns(b: ContestBrief, requireFutureDeadline: boolean, mediaBase: string) {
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
    title, theme,
    description: richText(b.description, mediaBase, CONTEST_DESCRIPTION_MAX, 'La description dépasse 4 000 caractères.'),
    rules: richText(b.rules, mediaBase, CONTEST_RULES_MAX, 'Le règlement dépasse 8 000 caractères.'),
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
    private readonly storage: S3StorageService,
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
    const data = { ...columns(b, true, this.storage.mediaBase), branding: await this.branding(a, b) };
    // category/subtitle/ctaLabel/href are the home banner's fields (PUB-7); the link needs the id, so it is set in the same transaction.
    const row = await this.prisma.$transaction(async (tx) => {
      const c = await tx.contest.create({
        data: { ...data, category: 'CONCOURS', subtitle: data.theme, ctaLabel: 'Participer', href: '', organizerId: a.organizerId, publishedAt: null },
      });
      await tx.contestEntryAudit.create({ data: { contestId: c.id, actorId: a.accountId, action: 'create' } });
      if (b.articleId) await this.linkArticle(tx, a, c.id, b.articleId);
      return tx.contest.update({ where: { id: c.id }, data: { href: `/concours/${c.id}` } });
    });
    return toDto(row, 0);
  }

  async update(a: ContestActor, id: string, b: ContestBrief): Promise<OrganizerContestDto> {
    const c = await this.owned(a, id);
    if (c.resultsPublishedAt) throw new ConflictException('Les résultats sont publiés : le concours ne peut plus changer.');
    // AD-9: what the staff review is what goes live; the submission is frozen until they decide.
    if (!c.publishedAt && c.submittedAt) throw new ConflictException("Le concours est en cours d'examen par l'équipe : il se modifie après sa décision.");
    const next = columns(b, !c.publishedAt, this.storage.mediaBase);
    if (c.publishedAt) {
      // A live contest is a promise to entrants: only text and a later deadline may change, never the terms.
      const same = (Object.keys(next) as (keyof typeof next)[])
        .filter((k) => k !== 'description' && k !== 'rules' && k !== 'endsAt')
        .every((k) => JSON.stringify(next[k]) === JSON.stringify((c as Record<string, unknown>)[k]));
      if (!same || (c.endsAt && next.endsAt < c.endsAt)) {
        throw new ConflictException('Après publication, seuls la description, le règlement et une date limite plus tardive sont modifiables.');
      }
    }
    const branding = b.branded === undefined ? c.branding : await this.branding(a, b); // a client that does not send it keeps it
    const row = await this.prisma.$transaction(async (tx) => {
      // Guarded on the state read above: a submission (or results) committing meanwhile makes it match nothing, so an
      // edit can never land on what the staff are reviewing.
      const { count } = await tx.contest.updateMany({
        where: { id, resultsPublishedAt: null, ...(c.publishedAt ? { publishedAt: { not: null } } : { publishedAt: null, submittedAt: null }) },
        data: { ...next, branding },
      });
      if (!count) throw new ConflictException('Le concours vient de changer (soumis, publié ou clos) : rechargez la page.');
      await tx.contestEntryAudit.create({ data: { contestId: id, actorId: a.accountId, action: 'update' } });
      if (b.articleId) await this.linkArticle(tx, a, id, b.articleId);
      return tx.contest.findUniqueOrThrow({ where: { id } });
    });
    return toDto(row, (await this.counts([id])).get(id) ?? 0);
  }

  /** A platform contest goes live directly (staff); an editor's is `submit`ted and approved by the staff (AD-9). */
  async publish(a: ContestActor, id: string): Promise<OrganizerContestDto> {
    const c = await this.owned(a, id);
    if (c.publishedAt) throw new ConflictException('Ce concours est déjà publié.');
    assertPublishable(c);
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.contestEntryAudit.create({ data: { contestId: id, actorId: a.accountId, action: 'publish' } });
      return tx.contest.update({ where: { id }, data: { publishedAt: new Date() } });
    });
    await this.tellJury(id, c.title);
    return toDto(row, 0);
  }

  /** AD-9 « Approuver »: an editor asks the staff to put the contest online. It stays a 404 to the public meanwhile. */
  async submit(a: ContestActor, id: string): Promise<OrganizerContestDto> {
    const c = await this.owned(a, id);
    if (c.publishedAt) throw new ConflictException('Ce concours est déjà publié.');
    if (c.submittedAt) throw new ConflictException("Ce concours attend déjà l'approbation de l'équipe.");
    assertPublishable(c);
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.contestEntryAudit.create({ data: { contestId: id, actorId: a.accountId, action: 'submit' } });
      return tx.contest.update({ where: { id }, data: { submittedAt: new Date(), rejectionReason: null } });
    });
    return toDto(row, 0);
  }

  /**
   * AD-9: the staff's decision on a pending editor contest. Approve = it goes live; refuse = back to draft with the
   * reason. Guarded on « still pending », so two staff deciding at once make one decision. The editor is told either way.
   */
  async review(a: ContestActor, id: string, decision: 'approve' | 'refuse', reason?: string, seenSubmittedAt?: string): Promise<void> {
    const c = await this.owned(a, id);
    if (c.publishedAt || !c.submittedAt) throw new ConflictException("Ce concours n'attend pas d'approbation.");
    // Staff never approve a submission they did not see: a stale page (refused, then resubmitted since) is a 409.
    if (decision === 'approve' && (!seenSubmittedAt || new Date(seenSubmittedAt).getTime() !== c.submittedAt.getTime())) {
      throw new ConflictException('Ce concours a changé depuis votre lecture, rechargez la page.');
    }
    const motif = reason?.trim() ?? '';
    if (decision === 'refuse' && (!motif || motif.length > CONTEST_REJECTION_MAX)) throw bad(`Indiquez le motif du refus (${CONTEST_REJECTION_MAX} caractères au plus).`);
    if (decision === 'approve') assertPublishable(c);
    const audit = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.contest.updateMany({
        where: { id, publishedAt: null, submittedAt: c.submittedAt }, // the very submission read above
        data: decision === 'approve' ? { publishedAt: new Date() } : { submittedAt: null, rejectionReason: motif },
      });
      if (!count) throw new ConflictException('Ce concours vient de changer, rechargez la page.');
      return tx.contestEntryAudit.create({ data: { contestId: id, actorId: a.accountId, action: decision, ...(decision === 'refuse' ? { detail: { reason: motif } } : {}) } });
    });
    if (c.organizerId) {
      const message = decision === 'approve' ? `Votre concours « ${c.title} » est approuvé : il est en ligne.` : `Votre concours « ${c.title} » n'a pas été approuvé : ${motif}`;
      await this.notify(c.organizerId, id, message, `review-${audit.id}`, 'contest_review');
    }
    if (decision === 'approve') await this.tellJury(id, c.title);
  }

  /** PE-6: the jury appointed on the draft hears of it once the contest is live (same key as an appointment's own notice). */
  private async tellJury(contestId: string, title: string): Promise<void> {
    const rows = await this.prisma.contestReviewer.findMany({ where: { contestId }, orderBy: { id: 'asc' }, take: 100, select: { id: true, accountId: true } }); // a jury is 100 at most
    for (const r of rows) await this.notify(r.accountId, contestId, `Vous faites désormais partie du jury de « ${title} ».`, `jury-reviewer-${r.id}`, 'contest_jury');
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
    // Participants are told through the fan-out queue (one job per entrant, expanded by the worker).
    try {
      await this.queue.enqueue('notifications-fanout', CONTEST_CLOSED_JOB, { contestId: id }, { idempotencyKey: `${CONTEST_CLOSED_JOB}-${id}` });
    } catch {
      this.logger.warn(`Closure fan-out enqueue failed for contest ${id}`);
    }
  }

  async entries(a: ContestActor, id: string, q: { cursor?: string; type?: string; accepted?: string }, identityDegraded = false): Promise<OrganizerEntriesResponse> {
    const c = await this.owned(a, id);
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
        participant: { select: { id: true, displayName: true, profileSlug: true, avatar: true, deletedAt: true } },
        work: { select: { id: true, slug: true, title: true, audienceRating: true, coverImage: true } },
        illustration: { select: { id: true, title: true, genres: true, image: true } },
        juryScores: { where: { reviewerId: a.accountId }, select: { criterion: true, value: true } },
        comments: { orderBy: { id: 'asc' }, take: 50, select: { id: true, body: true, visibleToApplicant: true, createdAt: true } },
      },
    });
    const more = rows.length > CONTEST_PAGE_SIZE;
    let page = rows.slice(0, CONTEST_PAGE_SIZE);
    page = await this.filter18(a, page, identityDegraded);
    const ids = page.map((r) => r.id);
    // The jury mean is computed on read from the per-reviewer rows; the results publication freezes it on the entry.
    const [means, tally] = await Promise.all([
      c.resultsPublishedAt ? null : this.means(ids),
      c.publicVoting ? this.prisma.contestVote.groupBy({ by: ['entryId'], where: { entryId: { in: ids } }, _count: { _all: true } }) : [],
    ]);
    const votes = new Map(tally.map((t) => [t.entryId, t._count._all]));
    return {
      items: page.map((r) => ({
        id: r.id,
        participant: entrant(r.participant),
        submission: r.work
          ? { type: 'work', id: r.work.id, title: r.work.title, href: `/oeuvre/${r.work.slug}`, image: r.work.coverImage }
          : { type: 'illustration', id: r.illustration!.id, title: r.illustration!.title, href: `/illustration/${r.illustration!.id}`, image: r.illustration!.image },
        publicVotes: votes.get(r.id) ?? 0,
        accepted: r.accepted, rank: r.rank, scores: means ? (means.get(r.id) ?? null) : (r.scores as Record<string, number> | null),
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
      // Disqualifying is a consequential decision: it always carries a reason, recorded in the audit.
      if (!dto.accepted && !reason) throw bad('Indiquez le motif de la disqualification.');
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
      const message = dto.accepted ? `Votre participation à « ${c.title} » a été acceptée.` : `Votre participation à « ${c.title} » n'a pas été retenue.`;
      await this.tellEntry(e, id, message, `decision-${entryId}-${dto.accepted ? 'accept' : 'reject'}`);
    }
  }

  private validateScores(c: Row, scores: Record<string, number>) {
    for (const [k, v] of Object.entries(scores)) {
      if (!c.judgingCriteria.includes(k)) throw bad(`Critère inconnu : ${k}.`);
      if (!Number.isInteger(v) || v < 0 || v > c.scoreScale) throw bad(`La note doit être un entier compris entre 0 et ${c.scoreScale}.`);
    }
  }

  /** The per-reviewer rows are the truth (one writer per row, so concurrent jurors never overwrite each other). */
  private async writeScores(tx: Prisma.TransactionClient, entryId: string, reviewerId: string, scores: Record<string, number>) {
    for (const [criterion, value] of Object.entries(scores)) {
      await tx.contestEntryScore.upsert({ where: { entryId_reviewerId_criterion: { entryId, reviewerId, criterion } }, create: { entryId, reviewerId, criterion, value }, update: { value } });
    }
  }

  /** Jury mean per criterion for these entries, from the per-reviewer rows. */
  private async means(entryIds: string[]): Promise<Map<string, Record<string, number>>> {
    const out = new Map<string, Record<string, number>>();
    if (!entryIds.length) return out;
    const rows = await this.prisma.contestEntryScore.groupBy({ by: ['entryId', 'criterion'], where: { entryId: { in: entryIds } }, _avg: { value: true } });
    for (const r of rows) out.set(r.entryId, { ...out.get(r.entryId), [r.criterion]: round1(r._avg.value ?? 0) });
    return out;
  }

  /** DR-10: a known minor (or an unreadable identity) never sees 18+ entries; a degraded identity is a 503. */
  private async filter18<T extends { work: { audienceRating: string } | null; illustration: { genres: string[] } | null }>(a: ContestActor, rows: T[], identityDegraded: boolean): Promise<T[]> {
    const is18 = (r: T) => (r.work ? isWork18Plus(r.work.audienceRating) : hasPlus18Genre(r.illustration?.genres ?? []));
    if (!rows.some(is18)) return rows;
    try {
      await this.ageGate.assertMayView18Plus(a.accountId, identityDegraded);
      return rows;
    } catch (e) {
      if (!(e instanceof ForbiddenException)) throw e;
      return rows.filter((r) => !is18(r));
    }
  }

  /** What each juror gave this entry, and the mean (organizer and staff only: plain jurors never see others' scores). */
  async entryScores(a: ContestActor, id: string, entryId: string): Promise<EntryScoresResponse> {
    await this.owned(a, id);
    await this.entry(a, id, entryId);
    const rows = await this.prisma.contestEntryScore.findMany({
      where: { entryId }, orderBy: { id: 'asc' }, take: 1000,
      select: { criterion: true, value: true, reviewer: { select: { id: true, displayName: true } } },
    });
    const byReviewer = new Map<string, { accountId: string; name: string; scores: Record<string, number> }>();
    for (const r of rows) {
      const e = byReviewer.get(r.reviewer.id) ?? { accountId: r.reviewer.id, name: r.reviewer.displayName, scores: {} };
      e.scores[r.criterion] = r.value;
      byReviewer.set(r.reviewer.id, e);
    }
    return { reviewers: [...byReviewer.values()], mean: (await this.means([entryId])).get(entryId) ?? {} };
  }

  /**
   * AD-9: the live leaderboard. Jury = mean per criterion, as a percentage of the maximum; public = votes against the
   * most-voted entry; blended with the contest's weighting when public voting is on. Stable tiebreak: oldest entry first.
   * Every entry is scored (two aggregate queries over the whole contest) BEFORE the cap, so the best RANKING_MAX are
   * returned whatever their id; `truncated` says when more exist. Winners are then designated through `setRanking`.
   */
  async leaderboard(a: ContestActor, id: string, identityDegraded = false): Promise<ContestRankingResponse> {
    const c = await this.owned(a, id);
    const scope = { contestId: id, accepted: true };
    const [avgs, votes] = await Promise.all([
      this.prisma.contestEntryScore.groupBy({ by: ['entryId', 'criterion'], where: { entry: scope }, _avg: { value: true } }),
      this.prisma.contestVote.groupBy({ by: ['entryId'], where: { entry: scope }, _count: { _all: true } }),
    ]);
    const total = new Map<string, number>();
    for (const r of avgs) if (c.judgingCriteria.includes(r.criterion)) total.set(r.entryId, (total.get(r.entryId) ?? 0) + (r._avg.value ?? 0));
    const tally = new Map(votes.map((v) => [v.entryId, v._count._all]));
    const maxVotes = Math.max(0, ...tally.values());
    const max = Math.max(1, c.judgingCriteria.length * c.scoreScale);
    const w = c.publicVoting ? c.publicWeight / 100 : 0;
    const scoreOf = (eid: string) => {
      const jury = ((total.get(eid) ?? 0) / max) * 100;
      const pub = maxVotes ? ((tally.get(eid) ?? 0) / maxVotes) * 100 : 0;
      return { jury, score: (1 - w) * jury + w * pub };
    };
    // Entries with a score or a vote, best first; the visibility and 18+ filters then thin the list (2x slack for the hidden ones).
    const scored = [...new Set([...total.keys(), ...(w ? tally.keys() : [])])].sort((x, y) => scoreOf(y).score - scoreOf(x).score || (x < y ? -1 : 1));
    const select = {
      id: true, rank: true, participant: { select: { id: true, displayName: true, profileSlug: true, avatar: true, deletedAt: true } },
      work: { select: { title: true, audienceRating: true } }, illustration: { select: { title: true, genres: true } },
    } as const;
    const where = { ...scope, ...(await this.visible(a)) };
    let rows = scored.length ? await this.prisma.contestEntry.findMany({ where: { ...where, id: { in: scored.slice(0, RANKING_MAX * 2) } }, select }) : [];
    if (rows.length < RANKING_MAX && scored.length <= RANKING_MAX * 2) {
      // Fewer scored entries than the cap: fill with the unscored ones (score 0), oldest first.
      const fill = await this.prisma.contestEntry.findMany({ where: { ...where, id: { notIn: scored.slice(0, RANKING_MAX * 2) } }, orderBy: { id: 'asc' }, take: RANKING_MAX - rows.length, select });
      rows = [...rows, ...fill];
    }
    rows = await this.filter18(a, rows, identityDegraded);
    const items = rows
      .map((e) => {
        const { jury, score } = scoreOf(e.id);
        return { entryId: e.id, participant: { id: e.participant.id, name: entrant(e.participant).name }, title: (e.work ?? e.illustration)?.title ?? '', juryScore: round1(jury), publicVotes: tally.get(e.id) ?? 0, score: round1(score), rank: e.rank };
      })
      .sort((x, y) => y.score - x.score || (x.entryId < y.entryId ? -1 : 1)) // UUIDv7 ids order by creation
      .slice(0, RANKING_MAX);
    const visibleTotal = await this.prisma.contestEntry.count({ where });
    return { items, publicWeight: c.publicWeight, publicVoting: c.publicVoting, winnerCount: c.winnerCount, truncated: visibleTotal > items.length };
  }

  /** AD-9: staff add an existing public work or illustration of a named creator. Same gates as a participation (public, not hidden, creator's own, 18+, blocks). */
  async addEntry(a: ContestActor, id: string, dto: AddEntryRequest, identityDegraded = false): Promise<void> {
    const c = await this.openForDecisions(a, id);
    if (!!dto.workId === !!dto.illustrationId) throw bad('Choisissez une œuvre ou une illustration.');
    const notFound = new NotFoundException('Cette participation est introuvable.');
    const creator = await this.prisma.account.findFirst({ where: { id: dto.creatorId, deletedAt: null, bannedAt: null }, select: { id: true } });
    // Blocks count both ways: the acting staff member's, and the contest organizer's (an editor who blocked this creator).
    if (!creator || (await this.blocks.hiddenAuthorIds(a.accountId)).has(creator.id)) throw notFound;
    if (c.organizerId && c.organizerId !== a.accountId && (await this.blocks.hiddenAuthorIds(c.organizerId)).has(creator.id)) throw notFound;
    const target = dto.workId
      ? await this.prisma.work.findFirst({ where: { id: dto.workId, ...PUBLIC_CONTENT, creators: { some: { accountId: creator.id, retiredAt: null } } }, select: { audienceRating: true } })
      : await this.prisma.illustration.findFirst({ where: { id: dto.illustrationId, artistId: creator.id, ...PUBLIC_CONTENT }, select: { genres: true } });
    if (!target) throw notFound;
    const row = { work: dto.workId ? { audienceRating: (target as { audienceRating: string }).audienceRating } : null, illustration: dto.illustrationId ? { genres: (target as { genres: string[] }).genres } : null };
    if (!(await this.filter18(a, [row], identityDegraded)).length) throw notFound;
    if (dto.workId && !(await rightsAllow(this.prisma, dto.workId, 'concours'))) throw new ConflictException(CONTEST_RIGHTS_REFUSED);
    if (await wasWithdrawn(this.prisma, id, dto)) throw new ConflictException(WITHDRAWN_REFUSED);
    try {
      await this.prisma.$transaction(async (tx) => {
        const e = await tx.contestEntry.create({ data: { contestId: id, participantId: creator.id, workId: dto.workId ?? null, illustrationId: dto.illustrationId ?? null }, select: { id: true } });
        await tx.contestEntryAudit.create({ data: { contestId: id, entryId: e.id, actorId: a.accountId, action: 'add-entry', detail: { creatorId: creator.id, workId: dto.workId ?? null, illustrationId: dto.illustrationId ?? null } } });
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Cette personne participe déjà à ce concours, ou cette œuvre y est déjà présentée.');
      throw e;
    }
    await this.notify(creator.id, id, `Une participation a été ajoutée en votre nom au concours « ${c.title} ».`, `added-${id}-${dto.workId ?? dto.illustrationId}`);
  }

  /** AD-9: public voting (and its weight in the ranking) can change while the contest is live; every change is audited. */
  async setVoting(a: ContestActor, id: string, dto: ContestVotingRequest): Promise<void> {
    const c = await this.openForDecisions(a, id);
    if (!Number.isInteger(dto.publicWeight) || dto.publicWeight < 0 || dto.publicWeight > 100) throw bad('La part du vote public doit être comprise entre 0 et 100.');
    const publicWeight = dto.publicVoting ? dto.publicWeight : 0;
    await this.prisma.$transaction(async (tx) => {
      await tx.contest.update({ where: { id }, data: { publicVoting: dto.publicVoting, publicWeight } });
      await tx.contestEntryAudit.create({
        data: { contestId: id, actorId: a.accountId, action: 'voting', detail: { from: { publicVoting: c.publicVoting, publicWeight: c.publicWeight }, to: { publicVoting: dto.publicVoting, publicWeight } } },
      });
    });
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
    if (dto.visibleToApplicant) await this.tellEntry(e, id, `Nouveau commentaire sur votre participation à « ${c.title} ».`, `comment-${created.id}`);
  }

  /** An entry's notice: to its participant (the key as is), or, once erased, to each live co-author of its work (owner
   *  2026-12-15; one key per co-author, so a retry never tells anyone twice). */
  private async tellEntry(e: Parameters<typeof entryAudience>[0], contestId: string, message: string, key: string) {
    for (const r of entryAudience(e)) await this.notify(r, contestId, message, r === e.participantId ? key : `${key}-${r}`);
  }

  /** Changes only the ranks it is given (`null` clears one); every other entry keeps its rank, so a filtered or paged client cannot wipe the rest. */
  async setRanking(a: ContestActor, id: string, dto: RankingRequest): Promise<void> {
    const c = await this.owned(a, id);
    if (c.resultsPublishedAt) throw new ConflictException('Les résultats sont publiés : le classement est définitif.');
    const ids = dto.ranks.map((r) => r.entryId);
    if (new Set(ids).size !== ids.length) throw bad('Chaque participation ne peut apparaître qu’une fois.');
    if (dto.ranks.some((r) => r.rank !== null && (!Number.isInteger(r.rank) || r.rank < 1))) throw bad('Les rangs commencent à 1.');
    if (dto.ranks.some((r) => r.rank !== null && r.rank > c.winnerCount)) throw new ConflictException(`Ce concours ne désigne que ${c.winnerCount} ${c.winnerCount > 1 ? 'places' : 'place'}.`);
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
    const visible = await this.visible(a);
    await this.prisma.$transaction(async (tx) => {
      // The contest row first (the lock a withdrawal takes too), then the ranked entries counted under it: no withdrawal
      // slips between the count and the publication. NO KEY UPDATE: see ContestsService.withdraw.
      const [locked] = await tx.$queryRaw<{ resultsPublishedAt: Date | null }[]>`SELECT "resultsPublishedAt" FROM "Contest" WHERE "id" = ${id}::uuid FOR NO KEY UPDATE`;
      if (locked?.resultsPublishedAt) throw new ConflictException('Les résultats sont déjà publiés.');
      if (!(await tx.contestEntry.count({ where: { contestId: id, accepted: true, rank: { not: null }, ...visible } }))) {
        throw bad("Classez au moins une participation avant de publier les résultats.");
      }
      await tx.contest.update({ where: { id }, data: { resultsPublishedAt: new Date() } });
      // The jury mean becomes the entry's own record: from here the public score cannot move with the rows.
      await tx.$executeRaw`UPDATE "ContestEntry" e SET scores = s.agg FROM (
        SELECT "entryId", jsonb_object_agg(criterion, m) AS agg FROM (
          SELECT "entryId", criterion, ROUND(AVG(value)::numeric, 1) AS m FROM "ContestEntryScore"
          WHERE "entryId" IN (SELECT id FROM "ContestEntry" WHERE "contestId" = ${id}::uuid) GROUP BY "entryId", criterion
        ) t GROUP BY "entryId") s WHERE e.id = s."entryId"`;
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

  /** PE-6: only an editor's contest is branded, and only with their own verified house (houseNameOf, Task 35). */
  private async branding(a: ContestActor, b: ContestBrief): Promise<string | null> {
    return a.organizerId && b.branded ? (await houseNameOf(this.prisma, a.organizerId)) || null : null;
  }

  /**
   * PE-6 « Lier un article existant »: an article the caller wrote announces this contest (the « Concours lié » sidebar).
   * AD-8's rules hold: an editor never touches a published article (only the rédaction does).
   */
  private async linkArticle(tx: Prisma.TransactionClient, a: ContestActor, contestId: string, articleId: string): Promise<void> {
    const art = await tx.article.findFirst({ where: { id: articleId, authorId: a.accountId }, select: { id: true, title: true, status: true } });
    if (!art) throw new NotFoundException('Cet article est introuvable.');
    if (a.organizerId && art.status !== 'draft' && art.status !== 'pending_review') throw new ConflictException('Cet article est publié : seule la rédaction peut le relier à un autre concours.');
    await tx.article.update({ where: { id: art.id }, data: { contestId } });
    await tx.articleEvent.create({ data: { articleId: art.id, articleTitle: art.title, actorId: a.accountId, action: 'update', detail: { fields: ['contestId'] } } });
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
      select: { id: true, ...ENTRY_AUDIENCE, work: { select: { audienceRating: true, ...ENTRY_AUDIENCE.work.select } }, illustration: { select: { genres: true } } },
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

  /** The visibility fragment of an entry for this organizer (PUBLIC_CONTENT, MC-10 blocks). An erased participant's
   *  entry stays (owner 2026-12-15): judged under « Utilisateur supprimé », and staff may still disqualify it. */
  private async visible(a: ContestActor): Promise<Prisma.ContestEntryWhereInput> {
    const hidden = await this.blocks.hiddenAuthorIds(a.accountId);
    return {
      OR: [{ work: PUBLIC_CONTENT }, { illustration: PUBLIC_CONTENT }],
      ...(hidden.size ? { participantId: { notIn: [...hidden] } } : {}),
    };
  }

  private async notify(recipientId: string, contestId: string, message: string, key: string, type: 'contest' | 'contest_review' | 'contest_jury' = 'contest') {
    try {
      await this.queue.enqueue('notifications-fanout', 'contest', { recipientId, type, refId: contestId, message }, { idempotencyKey: `contest-${key}` });
    } catch {
      this.logger.warn(`Notification enqueue failed for contest ${contestId}`); // best-effort: the decision is already recorded; no recipient data in the log
    }
  }

  private async counts(ids: string[]): Promise<Map<string, number>> {
    if (!ids.length) return new Map();
    const rows = await this.prisma.contestEntry.groupBy({ by: ['contestId'], where: { contestId: { in: ids } }, _count: { _all: true } });
    return new Map(rows.map((r) => [r.contestId, r._count._all]));
  }
}
