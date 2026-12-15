import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  MAX_TARGET_CHARS,
  NOVEL_STAGES,
  isNovelProject,
  manuscriptProse,
  manuscriptSignes,
  type NovelChapterState,
  type NovelStage,
  type UpdateManuscriptChapterRequest,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { isMemberOf } from './projects.service';
import { GROUP_GATE_CREATORS, assertCanWrite } from './members.service';
import { ScenarioDocumentsService } from './scenario-documents.service';
import { holderChange, recordRelay } from './relay';
import { MANUSCRIPT_WHERE, loadManuscripts, openCommentCount } from './manuscript';

const CHAPTER_SELECT = { id: true, workId: true, number: true, title: true, status: true, stage: true, holderId: true, targetChars: true } as const;

type Tx = Prisma.TransactionClient;

/**
 * Studio 6A/6B « romans » — the writes a novel's chapter carries itself (a manga chapter's planches
 * carry them instead): its stage, « la main », its objective in signes, and its place in the manuscript.
 * Every write is « Écriture »-gated; holder and stage changes land in the relay journal IN the same
 * transaction (chapter-level events: `chapterId`, no `pageId`).
 */
@Injectable()
export class NovelChaptersService {
  constructor(
    private readonly prisma: PrismaService,
    // « Dupliquer » copies the manuscript through the ONE chapter-document constructor.
    private readonly scenarios: ScenarioDocumentsService,
  ) {}

  // ── PATCH /chapters/:id/manuscript ─────────────────────────────────────────
  async update(accountId: string, chapterId: string, body: UpdateManuscriptChapterRequest): Promise<NovelChapterState> {
    const { chapter, project } = await this.resolve(accountId, chapterId);
    const data: { stage?: NovelStage; holderId?: string | null; targetChars?: number; prose?: string | null } = {};

    if (body.stage !== undefined) {
      if (!NOVEL_STAGES.includes(body.stage)) throw new BadRequestException('Étape inconnue.');
      if (body.stage !== chapter.stage) data.stage = body.stage;
    }
    if (body.holderId !== undefined && body.holderId !== chapter.holderId) {
      // CURRENT members only: the gate query already dropped retired rows (GROUP_GATE_CREATORS).
      if (body.holderId !== null && !isMemberOf(project, body.holderId)) throw new BadRequestException('Cette personne ne fait pas partie du groupe.');
      data.holderId = body.holderId;
    }
    if (body.targetChars !== undefined) {
      if (!Number.isInteger(body.targetChars) || body.targetChars < 1 || body.targetChars > MAX_TARGET_CHARS) {
        throw new BadRequestException('L’objectif de signes doit être un entier positif.');
      }
      data.targetChars = body.targetChars;
    }
    if (body.position !== undefined && (!Number.isInteger(body.position) || body.position < 1)) {
      throw new BadRequestException('La place du chapitre est invalide.');
    }

    if (data.stage === 'valide') {
      const manuscript = await this.manuscript(chapterId);
      const open = openCommentCount(manuscript);
      if (open > 0) {
        throw new ConflictException(`${open} commentaire${open > 1 ? 's ouverts empêchent' : ' ouvert empêche'} le passage en Validé.`);
      }
      // What the reader shows (DR-4 reads `Chapter.prose` for a Roman). Only when a manuscript exists:
      // a catalogue chapter whose prose was imported must never be wiped by validating it.
      if (manuscript?.scenarioDoc) data.prose = manuscriptProse(manuscript.scenarioDoc.contentJson) || null;
    }

    await this.prisma.$transaction(async (tx) => {
      if (Object.keys(data).length > 0) await tx.chapter.update({ where: { id: chapterId }, data });
      if (data.holderId !== undefined) {
        const change = holderChange(accountId, chapter.holderId ? [chapter.holderId] : [], data.holderId ? [data.holderId] : []);
        if (change) await recordRelay(tx, { projectId: project.id, chapterId, actorId: accountId, toId: change.toId, kind: change.kind });
      }
      if (data.stage) await recordRelay(tx, { projectId: project.id, chapterId, actorId: accountId, kind: 'stage', stage: data.stage });
      if (body.position !== undefined && (await place(tx, chapter.workId, chapterId, body.position)) === 'blocked') {
        throw new ConflictException('Un chapitre en ligne garde son numéro : réordonnez autour de lui.');
      }
    });

    const state = await loadManuscripts(this.prisma, project.id, [{ ...chapter, ...data }]);
    return state.get(chapterId)!;
  }

  // ── POST /chapters/:id/duplicate ───────────────────────────────────────────
  /** « Dupliquer »: « <titre> (copie) » right after the source, same objective, the manuscript draft
   *  copied (not its versions or comments). Starts in Brouillon when there is text, else in Plan. */
  async duplicate(accountId: string, chapterId: string): Promise<{ id: string }> {
    const { chapter, project } = await this.resolve(accountId, chapterId);
    const source = await this.manuscript(chapterId);
    const hasText = !!source?.scenarioDoc && manuscriptSignes(source.scenarioDoc.contentJson) > 0;

    const copy = await this.prisma.$transaction(async (tx) => {
      await lockWork(tx, chapter.workId);
      const max = await tx.chapter.aggregate({ where: { workId: chapter.workId }, _max: { number: true } });
      const created = await tx.chapter.create({
        data: {
          workId: chapter.workId,
          number: (max._max.number ?? 0) + 1,
          title: `${chapter.title ?? `Chapitre ${chapter.number}`} (copie)`,
          targetChars: chapter.targetChars,
          stage: hasText ? 'brouillon' : 'plan',
          status: 'draft',
        },
        select: { id: true, number: true },
      });
      // Behind a published chapter it simply stays last (published numbers never move).
      await place(tx, chapter.workId, created.id, { after: chapterId });
      return created;
    });

    // Outside the transaction: the document constructor writes the v1 blob to object storage.
    if (source?.scenarioDoc) {
      // `slug!`: a Studio-reachable project always has one (the column is nullable for legacy rows only).
      await this.scenarios.createChapterScenario(accountId, copy, { ...project, slug: project.slug! }, {
        ydocState: source.scenarioDoc.ydocState,
        contentJson: source.scenarioDoc.contentJson,
        contributorIds: source.scenarioDoc.contributorIds,
      });
    }
    return { id: copy.id };
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  /** Chapter → project, member (else 404, no leak), « Écriture » (403), and a novel (400). */
  private async resolve(accountId: string, chapterId: string) {
    const chapter = await this.prisma.chapter.findUnique({ where: { id: chapterId }, select: CHAPTER_SELECT });
    const project = chapter
      ? await this.prisma.project.findFirst({
          where: { workId: chapter.workId, deletedAt: null },
          select: { id: true, slug: true, title: true, ownerId: true, deletedAt: true, kind: true, work: { select: { format: true, creators: GROUP_GATE_CREATORS } } },
        })
      : null;
    if (!chapter || !project || !isMemberOf(project, accountId)) throw new NotFoundException('Chapitre introuvable');
    assertCanWrite(project, accountId);
    if (!isNovelProject(project.kind, project.work?.format)) {
      throw new BadRequestException('Ce projet n’est pas un roman : ses planches portent les étapes.');
    }
    return { chapter, project };
  }

  private manuscript(chapterId: string) {
    return this.prisma.asset.findFirst({
      where: MANUSCRIPT_WHERE(chapterId),
      orderBy: { createdAt: 'asc' },
      select: { currentVersion: true, scenarioDoc: { select: { contentJson: true, ydocState: true, contributorIds: true, comments: { select: { version: true } } } } },
    });
  }
}

/** Serializes every renumbering of this work (and CS-7's quick-create, which takes the same lock). A row
 *  lock inside the transaction — PgBouncer transaction mode is fine with it (nothing session-scoped). */
function lockWork(tx: Tx, workId: string) {
  return tx.$executeRaw`SELECT 1 FROM "Work" WHERE id = ${workId}::uuid FOR UPDATE`;
}

/**
 * Moves a chapter to a 1-based place (or right after another chapter) and renumbers the ones in
 * between. The existing numbers are reused IN ORDER, so gaps survive. Two phases (park on negatives,
 * then write) so `@@unique([workId, number])` never sees a transient clash. A published chapter never
 * changes number — its number is its reader URL — so such a move is refused (`'blocked'`).
 */
async function place(tx: Tx, workId: string, chapterId: string, target: number | { after: string }): Promise<'moved' | 'same' | 'blocked'> {
  await lockWork(tx, workId);
  const all = await tx.chapter.findMany({ where: { workId }, orderBy: { number: 'asc' }, select: { id: true, number: true, status: true } });
  const from = all.findIndex((c) => c.id === chapterId);
  const wanted = typeof target === 'number' ? target - 1 : all.findIndex((c) => c.id === target.after) + 1;
  const to = Math.min(Math.max(wanted, 0), all.length - 1);
  if (from < 0 || from === to) return 'same';

  const order = [...all];
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved!);
  const moves = order.map((c, i) => ({ c, n: all[i]!.number })).filter(({ c, n }) => c.number !== n);
  if (moves.some(({ c }) => c.status === 'published')) return 'blocked';
  // ponytail: one UPDATE per moved chapter, twice — a manuscript is tens of chapters.
  for (const [i, { c }] of moves.entries()) await tx.chapter.update({ where: { id: c.id }, data: { number: -(i + 1) } });
  for (const { c, n } of moves) await tx.chapter.update({ where: { id: c.id }, data: { number: n } });
  return 'moved';
}
