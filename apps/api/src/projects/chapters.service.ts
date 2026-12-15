import { uuidv7 } from '../prisma/uuid.util'; // the raw INSERT must supply its own id (Prisma's @default can't reach it)
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type {
  ChapterDto,
  ChapterListResponse,
  ChapterPageRef,
  CreateChapterRequest,
  PageFileTag,
  PublishChapterRequest,
  PublishChapterResponse,
  UpdateChapterRequest,
} from '@encre-et-plume/shared';
import {
  CONTENT_WARNINGS,
  PROJECT_RHYTHMS,
  DEFAULT_TARGET_PAGES,
  PAGE_STAGES,
  UNPUBLISH_LOCK_MS,
  chapterProgressPct,
  normalizeHashtags,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { syncWorkChapterCount } from '../works/chapter-count';
import { AssetsService } from './assets.service';
import { isMemberOf, resolveCoverMedia } from './projects.service';
import { MediaService } from '../media/media.service';
import { GROUP_GATE_CREATORS, assertCanWrite, canManageProject, hasGroupPermission } from './members.service';
import { QueueService } from '../queue/queue.service';
import { CHAPTER_RELEASE_JOB, scheduleNextRelease, syncNextRelease, type ChapterReleaseJob } from './chapter-release';
import { RIGHTS_PENDING_MESSAGE, commitChapterPublish } from './chapter-publish';
import { RedisService } from '../redis/redis.service';
import { PUBLIC_LIST_CACHES } from '../moderation/visibility';

/** A board card at the last `PAGE_STAGES` step counts as done for the derived progress. */
const TERMINAL_STAGE = PAGE_STAGES[PAGE_STAGES.length - 1];

/** R3-4 — retries left for the residual READ COMMITTED overlap the in-statement number can still lose. */
const QUICK_CREATE_ATTEMPTS = 5;

/**
 * The wire may still CARRY a `targetPages: null` (R2-7's "clear the target" body, retired by R3-2),
 * so the service answers with its own French 400 instead of class-validator's shape error.
 */
type CreateChapterBody = Omit<CreateChapterRequest, 'targetPages'> & { targetPages?: number | null };
type UpdateChapterBody = Omit<UpdateChapterRequest, 'targetPages'> & { targetPages?: number | null };

type ProjectRow = {
  id: string;
  ownerId: string;
  archivedAt?: Date | null;
  visibility: string;
  workId: string;
  work: { creators: { accountId: string; groupRole: string; permissions: string[] }[] } | null;
};

type ChapterRow = {
  id: string;
  workId: string;
  number: number;
  title: string | null;
  resume: string | null;
  status: string;
  likeCount: number;
  targetPages: number;
  hasCover: boolean;
  coverImage: string | null;
  warnings: string[];
  tags: string[];
  endNote: string | null;
  publishAt: Date;
  firstPublishedAt: Date | null;
  onlineAt: Date | null;
};

type PageRow = {
  id: string;
  chapterId: string | null;
  title: string;
  stage: string;
  position: number;
  fileTags: string[];
  /** R6-1a — the card's linked `page` asset (at most one: CS-3 keeps dessin/page single-linked). */
  assetLinks: { asset: { mediaId: string } | null }[];
};

const PROJECT_GATE_INCLUDE = { work: { include: { creators: GROUP_GATE_CREATORS } } } as const;

/** Studio 5F — CS-10 « Publier un chapitre » is the group's leadership (redesign 5D: Fondation only). */
const PUBLISH_FORBIDDEN = 'Seule la direction du groupe peut publier un chapitre.';
const RELEASE_OPTIONS = ['premium', 'allowComments', 'allowOffline', 'readingVersion'] as const;

const CHAPTER_SELECT = {
  id: true,
  workId: true,
  number: true,
  title: true,
  resume: true,
  status: true,
  likeCount: true,
  targetPages: true,
  hasCover: true, // CS-6 — rides the row already fetched; no extra query for the cover toggle
  // Studio 5E « La fiche du chapitre »
  coverImage: true,
  warnings: true,
  tags: true,
  endNote: true,
  publishAt: true,
  firstPublishedAt: true, // PUB-1: once online, never hard-deleted
  onlineAt: true, // PUB-1: the 24 h unpublish lock
} as const;

const PAGE_REF_SELECT = {
  id: true,
  chapterId: true,
  title: true,
  stage: true,
  // R6-1a — the strip draws the card, so the ref carries what the card IS: its tags (`double` → a
  // 2×-wide tile) and its artwork. Joined in the SAME page query — never one lookup per card.
  fileTags: true,
  position: true, // R8-1 — the slot the badge's page number derives from
  assetLinks: {
    where: { asset: { type: 'page' as const } },
    select: { asset: { select: { mediaId: true } } },
    orderBy: { createdAt: 'asc' as const },
    take: 1,
  },
} as const;

/**
 * CS-7 "Chapitres" tab — chapter CRUD plus the page-link strip.
 *
 * Every mutation goes through `assertCanWrite` (the CS-10 seam in members.service) — imported, never
 * re-derived: CS-3 and CS-4 each wired a gate per-route and left a sibling caller open. Reads are
 * member-gated with the same 404/403 matrix as the workspace read.
 *
 * `progressPct` and `plancheCount` are DERIVED per request from the linked board cards; the stored
 * `Chapter.plancheCount` / `likeCount` columns belong to the DR reader side and are never written here.
 * `ChapterStatus` (draft|scheduled|published) stays the single status enum — the tab's
 * "en_cours"/"publie" vocabulary is a view-model mapping.
 */
@Injectable()
export class ChaptersService {
  constructor(
    private readonly prisma: PrismaService,
    // R6-1b — thumbnails go through CS-3's ONE public/signed resolution (F-10: no bytes from the API).
    private readonly assets: AssetsService,
    // Studio 5E — the chapter cover resolves through the SAME F-10 check as the project cover.
    private readonly media: MediaService,
    // Studio 5F — a scheduled release + the follower fan-out run off the request path (F-8).
    private readonly queue: QueueService,
    // PUB-1 — an unpublish drops the work page and the 60 s public lists, like a moderation hide.
    private readonly redis: RedisService,
  ) {}

  private readonly logger = new Logger(ChaptersService.name);

  // ── GET /projects/:slug/chapters ───────────────────────────────────────────
  async list(accountId: string, slug: string): Promise<ChapterListResponse> {
    const project = await this.loadProjectBySlug(accountId, slug);
    const chapters = (await this.prisma.chapter.findMany({
      where: { workId: project.workId },
      orderBy: { number: 'asc' },
      select: CHAPTER_SELECT,
    })) as unknown as ChapterRow[];

    const pagesByChapter = await this.loadPagesFor(chapters.map((c) => c.id));
    return {
      chapters: chapters.map((c) => toChapterDto(c, project.id, pagesByChapter.get(c.id) ?? [])),
      canWrite: hasGroupPermission(project, accountId, 'ecriture'),
    };
  }

  // ── POST /projects/:slug/chapters ──────────────────────────────────────────
  async create(accountId: string, slug: string, body: CreateChapterBody): Promise<ChapterDto> {
    const project = await this.loadProjectBySlug(accountId, slug);
    assertCanWrite(project, accountId);
    const workId = project.workId;
    const resume = body.resume?.trim() ? body.resume.trim() : null;
    const targetPages = assertTargetPages(body.targetPages);

    // The Chapitres form sends an explicit number — the 409 here IS the F5 collision warning.
    if (body.number !== undefined) {
      const number = assertNumber(body.number);
      await this.assertNumberFree(workId, number, null);
      const chapter = (await this.prisma.chapter.create({
        data: chapterData(workId, assertTitle(body.title ?? ''), number, resume, targetPages),
        select: CHAPTER_SELECT,
      })) as unknown as ChapterRow;
      await syncWorkChapterCount(this.prisma, workId);
      return toChapterDto(chapter, project.id, []);
    }

    // R2-2 quick-create (the Tableau "＋" chip): the number is assigned SERVER-SIDE.
    //
    // R3-4 — round 2 read `max` first, then inserted. Past ~5 simultaneous clicks the retry cap was
    // exhausted and a raw Prisma error escaped as an unhandled 500 (QA measured 3/10 at 10 concurrent).
    // Two changes close it, and the second one is NOT optional:
    //  1. the number is computed INSIDE the insert (`SELECT COALESCE(MAX(number),0)+1`), so there is
    //     no read-then-write window in application code;
    //  2. the work row is locked `FOR UPDATE` first. Measured against the local DB: (1) alone still
    //     lost 1/8, 3/16 and 12/25, because under READ COMMITTED every concurrent statement reads the
    //     SAME committed max. With the lock: 25/25 distinct in 36 ms.
    // `@@unique([workId, number])` stays the backstop (the explicit-number path takes no lock), a
    // retry absorbs that residue, and an exhausted retry is a mapped 503 — a button click must never
    // produce a 500.
    const title = body.title?.trim() ? body.title.trim() : null;
    for (let attempt = 0; ; attempt++) {
      try {
        const chapter = await this.prisma.$transaction(async (tx) => {
          // `::uuid` on every id parameter: the columns are native `uuid` since the UUIDv7 pass, and
          // a bound JS string arrives as text — `uuid = text` has no operator in Postgres.
          await tx.$executeRaw`SELECT 1 FROM "Work" WHERE id = ${workId}::uuid FOR UPDATE`;
          const rows = (await tx.$queryRaw`
            INSERT INTO "Chapter" ("id", "workId", "number", "title", "resume", "targetPages", "status")
            SELECT ${uuidv7()}::uuid, ${workId}::uuid, next.n,
                   COALESCE(${title}::text, 'Chapitre ' || next.n), ${resume}::text,
                   ${targetPages}::int, 'draft'::"ChapterStatus"
            FROM (SELECT COALESCE(MAX("number"), 0) + 1 AS n FROM "Chapter" WHERE "workId" = ${workId}::uuid) next
            RETURNING "id", "workId", "number", "title", "resume", "status", "likeCount", "targetPages"
          `) as unknown as ChapterRow[];
          return rows[0];
        });
        // Outside the transaction on purpose: the quick-create path holds a `FOR UPDATE` lock on
        // the work row (R3-4) and must stay as short as possible.
        await syncWorkChapterCount(this.prisma, workId);
        return toChapterDto(chapter, project.id, []);
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
        if (attempt >= QUICK_CREATE_ATTEMPTS - 1) {
          throw new ServiceUnavailableException('Trop de créations simultanées. Réessayez.');
        }
      }
    }
  }

  // ── PATCH /chapters/:id ────────────────────────────────────────────────────
  async update(accountId: string, chapterId: string, body: UpdateChapterBody): Promise<ChapterDto> {
    const { chapter, project } = await this.loadWritableChapter(accountId, chapterId);

    const data: {
      title?: string;
      number?: number;
      resume?: string | null;
      targetPages?: number;
      hasCover?: boolean;
      coverImage?: string | null;
      warnings?: string[];
      tags?: string[];
      endNote?: string | null;
      publishAt?: Date;
      premium?: boolean;
      allowComments?: boolean;
      allowOffline?: boolean;
      readingVersion?: boolean;
    } = {};
    if (body.title !== undefined) data.title = assertTitle(body.title);
    if (body.number !== undefined) {
      data.number = assertNumber(body.number);
      await this.assertNumberFree(chapter.workId, data.number, chapter.id);
    }
    if (body.resume !== undefined) data.resume = body.resume.trim() ? body.resume.trim() : null;
    // CS-6 — the « Couverture » toggle. A plain boolean field on the chapter, not a resource of its
    // own: the cover is always the first page, this only says whether the chapter opens on one.
    if (body.hasCover !== undefined) data.hasCover = Boolean(body.hasCover);
    // R3-2: the planned length can no longer be cleared — `null` is a 400, like any non-positive value.
    if (body.targetPages !== undefined) data.targetPages = assertTargetPages(body.targetPages);
    // Studio 5E — the chapter sheet.
    if (body.warnings !== undefined) data.warnings = assertWarnings(body.warnings);
    if (body.tags !== undefined) data.tags = normalizeHashtags(body.tags);
    if (body.endNote !== undefined) data.endNote = body.endNote?.trim() ? body.endNote.trim() : null;
    if (body.publishAt !== undefined) {
      // An online chapter's release date is history, not an announcement.
      if (chapter.status === 'published') {
        throw new ConflictException('Ce chapitre est déjà en ligne : sa date de sortie ne se modifie plus.');
      }
      data.publishAt = assertPublishAt(body.publishAt);
    }
    // Studio 5F « Enregistrer le brouillon » — the release options are a publishing decision, so they
    // carry the « Publier un chapitre » gate (leadership), not « Écriture ».
    const options = RELEASE_OPTIONS.filter((k) => body[k] !== undefined);
    if (options.length > 0) {
      if (!canManageProject(project, accountId)) throw new ForbiddenException(PUBLISH_FORBIDDEN);
      for (const k of options) data[k] = Boolean(body[k]);
    }
    if (body.coverImage !== undefined) {
      data.coverImage = body.coverImage === null ? null : await resolveCoverMedia(this.media, accountId, body.coverImage.mediaId);
    }

    const updated =
      Object.keys(data).length > 0
        ? ((await this.prisma.chapter.update({ where: { id: chapterId }, data, select: CHAPTER_SELECT })) as unknown as ChapterRow)
        : chapter;
    const pages = await this.loadPagesFor([chapterId]);
    return toChapterDto(updated, project.id, pages.get(chapterId) ?? []);
  }

  // ── PATCH /chapters/:id/page-order ─────────────────────────────────────────
  /**
   * CS-6 B1 — « Réorganiser les pages ». The body is the chapter's COMPLETE page order, not a delta.
   *
   * Two write paths now reach `Page.position`, deliberately: CS-7's `PATCH /pages/:id { position }`
   * moves ONE card (possibly across chapters), this one rewrites one chapter's whole permutation.
   * Different units of work, and this is the story's named contract. Both leave the slots dense
   * 0..n-1 (pinned by a spec that runs one after the other).
   */
  async reorderPages(accountId: string, chapterId: string, body: { pageIds: string[] }): Promise<ChapterDto> {
    const { chapter, project } = await this.loadWritableChapter(accountId, chapterId);

    const current = (await this.prisma.page.findMany({
      where: { chapterId },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, position: true },
    })) as unknown as { id: string; position: number }[];

    const wanted = body.pageIds ?? [];
    const known = new Map(current.map((p) => [p.id, p.position]));
    // A COMPLETE permutation or nothing: same length, no duplicate, no foreign id. This is what
    // keeps the slots contiguous and stops a stale grid from silently dropping a card.
    if (wanted.length !== current.length || new Set(wanted).size !== wanted.length || wanted.some((id) => !known.has(id))) {
      throw new BadRequestException('L’ordre des pages est invalide.');
    }

    // ponytail: one UPDATE per card that actually moved — a chapter is tens of cards, so a single
    // CASE-expression write would be premature (same call as CS-7's per-card placement path).
    //
    // Nothing else to write: the chapter's cover is "whatever opens it" (user, 2026-08-01), so
    // reordering IS re-designating it — the rule is `effectiveCoverPageId`, applied at render time
    // from this very order. There is no stored designation left to keep in step.
    await this.prisma.$transaction(async (tx) => {
      for (const [i, id] of wanted.entries()) {
        if (known.get(id) !== i) await tx.page.update({ where: { id }, data: { position: i } });
      }
    });

    const pages = await this.loadPagesFor([chapterId]);
    return toChapterDto(chapter, project.id, pages.get(chapterId) ?? []);
  }

  // ── POST /chapters/:id/publish ─────────────────────────────────────────────
  /**
   * Studio 5F « Publier le chapitre ». The « Avant de publier » checklist is re-run HERE on the
   * database (`chapterPublishBlockers`, the same rule the screen draws) — the client's view of it is
   * never trusted. On success, in ONE transaction:
   *  - the reader `Planche` rows (what DR-4 reads) are rebuilt from the board pages, in slot order, each
   *    with its publishable file (`plancheArt`: lettrage › encrage › pre-rework page) — re-publishing a
   *    scheduled chapter refreshes them;
   *  - the chapter goes `published` (date not in the future) or `scheduled` + the release options;
   *  - the œuvre enters the catalog with its first chapter (`Work.publishedAt`, only when unset).
   * A scheduled release and the follower fan-out are queued AFTER the commit (F-8).
   */
  async publish(accountId: string, chapterId: string, body: PublishChapterRequest): Promise<PublishChapterResponse> {
    const chapter = (await this.prisma.chapter.findUnique({ where: { id: chapterId }, select: CHAPTER_SELECT })) as unknown as ChapterRow | null;
    if (!chapter) throw new NotFoundException('Chapitre introuvable');
    const project = (await this.prisma.project.findFirst({
      where: { workId: chapter.workId, deletedAt: null },
      include: PROJECT_GATE_INCLUDE,
    })) as unknown as ProjectRow | null;
    if (!project) throw new NotFoundException('Chapitre introuvable');
    assertMember(project, accountId);
    if (!canManageProject(project, accountId)) throw new ForbiddenException(PUBLISH_FORBIDDEN);
    if (project.archivedAt) throw new ConflictException('Ce projet est archivé : restaurez-le pour publier.');
    if (chapter.status === 'published') throw new ConflictException('Ce chapitre est déjà en ligne.');

    const now = new Date();
    const asked = body.publishAt ? new Date(body.publishAt) : now;
    if (Number.isNaN(asked.getTime())) throw new BadRequestException('La date de sortie est invalide.');
    const live = asked.getTime() <= now.getTime();
    const publishAt = live ? now : asked;

    // CS-9: « Rythme » is required to schedule a series (a work with several chapters); an explicit
    // `cadence` sets the project's rhythm in the same transaction.
    if (body.cadence !== undefined && !(PROJECT_RHYTHMS as readonly string[]).includes(body.cadence)) {
      throw new BadRequestException('Le rythme choisi est inconnu.');
    }
    const rhythm = body.cadence ?? (project as unknown as { rhythm?: string | null }).rhythm ?? null;
    if (!live && !rhythm && (await this.prisma.chapter.count({ where: { workId: chapter.workId } })) > 1) {
      throw new BadRequestException('Choisissez un rythme pour programmer une série de chapitres.');
    }

    const result = await commitChapterPublish(this.prisma, chapter, body, publishAt, now, live, body.cadence);
    if ('blockers' in result) {
      const message = result.blockers.includes('droits')
        ? RIGHTS_PENDING_MESSAGE
        : 'Ce chapitre ne peut pas encore être publié.';
      throw new ConflictException({ statusCode: 409, message, blockers: result.blockers });
    }
    if (live) await syncWorkChapterCount(this.prisma, chapter.workId);
    await syncNextRelease(this.prisma, chapter.workId);
    // CS-9: the rhythm proposes the next slot; the next chapter goes out only if it passes the same gate.
    if (live) {
      try {
        await scheduleNextRelease(this.prisma, this.queue, chapter.workId, now);
      } catch (e) {
        this.logger.error(`next release scheduling failed for ${chapter.workId}: ${(e as Error).message}`);
      }
    }

    // A live chapter needs a job only to tell its followers; a scheduled one always needs its release.
    if (!live || body.notifyFollowers) {
      const job: ChapterReleaseJob = { chapterId, publishAt: publishAt.toISOString(), notifyFollowers: Boolean(body.notifyFollowers) };
      try {
        await this.queue.enqueue('maintenance', CHAPTER_RELEASE_JOB, job, {
          ...(live ? {} : { delayMs: publishAt.getTime() - now.getTime() }),
          idempotencyKey: `chapter-release-${chapterId}-${publishAt.getTime()}`,
        });
      } catch (e) {
        // The publish is committed; a queue outage must not turn it into an error. A scheduled chapter
        // left without its job is re-published from the Studio (see chapter-release.ts).
        this.logger.error(`chapter-release enqueue failed for ${chapterId}: ${(e as Error).message}`);
      }
    }

    return { status: live ? 'published' : 'scheduled', publishAt: publishAt.toISOString(), planches: result.planches };
  }

  // ── POST /chapters/:id/unpublish ───────────────────────────────────────────
  /**
   * PUB-1 « Dépublier »: the leadership takes a published (or scheduled) chapter back to draft. Readers lose it
   * (the reader planches are dropped, rebuilt by the next publish; a pending release job finds a draft and does
   * nothing), the calendar and the bell's « nouveau chapitre » notices drop it. The last chapter online takes the
   * œuvre out of the catalogue, sitemap and search (`Work.publishedAt`), which is what lets CS-16 delete the project.
   * Earnings, reading history, comments and likes are untouched. The redesign's 5F rule holds server-side: a
   * chapter is « irréversible pour les 24 premières heures ».
   */
  async unpublish(accountId: string, chapterId: string): Promise<void> {
    const chapter = (await this.prisma.chapter.findUnique({ where: { id: chapterId }, select: CHAPTER_SELECT })) as unknown as ChapterRow | null;
    if (!chapter) throw new NotFoundException('Chapitre introuvable');
    const project = (await this.prisma.project.findFirst({
      where: { workId: chapter.workId, deletedAt: null },
      include: PROJECT_GATE_INCLUDE,
    })) as unknown as ProjectRow | null;
    if (!project) throw new NotFoundException('Chapitre introuvable');
    assertMember(project, accountId);
    if (!canManageProject(project, accountId)) throw new ForbiddenException('Seule la direction du groupe peut dépublier un chapitre.');
    if (chapter.status === 'draft') throw new ConflictException('Ce chapitre n’est pas publié.');
    if (chapter.status === 'published' && Date.now() - (chapter.onlineAt ?? chapter.publishAt).getTime() < UNPUBLISH_LOCK_MS) {
      throw new ConflictException('Un chapitre se retire 24 heures après sa mise en ligne.');
    }
    const workId = chapter.workId;
    await this.prisma.$transaction(async (tx) => {
      // Same row lock as publish and CS-16 delete: the « anything still online? » read below cannot race them.
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Project" WHERE "workId" = ${workId}::uuid AND "deletedAt" IS NULL FOR UPDATE`;
      if (locked.length === 0) throw new ConflictException('Ce projet a été supprimé.');
      const { count } = await tx.chapter.updateMany({
        where: { id: chapterId, status: chapter.status as 'published' | 'scheduled' },
        data: { status: 'draft', announcedAt: null, announceDoneAt: null, rightsHeldAt: null, notifyFollowers: false },
      });
      if (!count) throw new ConflictException('Le chapitre a changé entre-temps, rechargez la page.');
      // Derived from the board on publish; left behind, a later chapter delete would orphan them onto the work grid.
      await tx.planche.deleteMany({ where: { chapterId } });
      if (!(await tx.chapter.count({ where: { workId, status: { in: ['published', 'scheduled'] } } }))) {
        // The first-publication date stays on the chapters (firstPublishedAt): a republish restores it (chapter-publish.ts).
        await tx.work.update({ where: { id: workId }, data: { publishedAt: null } });
        await tx.project.updateMany({ where: { workId }, data: { archivedPublishedAt: null } });
      }
      // AD-10 / « nothing consequential is silent »: the group's history (the GroupEvent trigger mirrors it to the log).
      await tx.groupEvent.create({ data: { projectId: project.id, workId, actorId: accountId, kind: 'chapter_unpublished', after: { chapterNumber: chapter.number, title: chapter.title } } });
    });
    await syncWorkChapterCount(this.prisma, workId);
    await syncNextRelease(this.prisma, workId);
    try {
      const work = await this.prisma.work.findUnique({ where: { id: workId }, select: { slug: true } });
      if (work) {
        await this.redis.del(`work:${work.slug}`);
        await this.redis.delByPattern(`work:${work.slug}:*`); // its chapter and planche lists
      }
      for (const pattern of PUBLIC_LIST_CACHES) await this.redis.delByPattern(pattern);
    } catch (e) {
      this.logger.error(`unpublish cache drop failed for ${workId}: ${(e as Error).message}`); // best-effort: the 60 s TTLs catch up
    }
    try {
      // Literal type in the SQL so the partial index (refId WHERE type = 'release') serves it.
      await this.prisma.$executeRaw`DELETE FROM "Notification" WHERE "type" = 'release' AND "refId" = ${chapterId}::uuid`;
    } catch (e) {
      this.logger.error(`release notices cleanup failed for ${chapterId}: ${(e as Error).message}`); // best-effort: the unpublish is committed
    }
  }

  // ── DELETE /chapters/:id ───────────────────────────────────────────────────
  async remove(accountId: string, chapterId: string): Promise<void> {
    const { chapter, project } = await this.loadWritableChapter(accountId, chapterId);
    // Like unpublishing: a chapter is the group's, deleting one is the leadership's decision.
    if (!canManageProject(project, accountId)) throw new ForbiddenException('Seule la direction du groupe peut supprimer un chapitre.');
    const workId = chapter.workId;
    await this.prisma.$transaction(async (tx) => {
      // The publish path's lock: a racing publish (or release) cannot slip between the checks below and the delete.
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Project" WHERE "workId" = ${workId}::uuid AND "deletedAt" IS NULL FOR UPDATE`;
      if (locked.length === 0) throw new ConflictException('Ce projet a été supprimé.');
      const row = await tx.chapter.findUnique({ where: { id: chapterId }, select: { status: true, firstPublishedAt: true } });
      if (!row) throw new NotFoundException('Chapitre introuvable');
      // PUB-1: a chapter once online has readers, comments and likes: a record, never hard-deleted. Defense in depth,
      // any reader trace counts as « was online » even without the marker (and its FK RESTRICT would refuse anyway).
      const traces =
        row.firstPublishedAt ||
        row.status === 'published' ||
        (await tx.readingProgress.findFirst({ where: { chapterId }, select: { id: true } })) ||
        (await tx.comment.findFirst({ where: { targetType: 'chapter', targetId: chapterId }, select: { id: true } })) ||
        (await tx.reaction.findFirst({ where: { targetType: 'chapter', targetId: chapterId }, select: { id: true } }));
      if (traces) {
        throw new ConflictException('Un chapitre déjà paru ne se supprime pas : dépubliez-le, il reste dans le projet avec ses commentaires et l’historique des lecteurs.');
      }
      if (row.status === 'scheduled') throw new ConflictException('Ce chapitre est programmé : annulez d’abord sa sortie depuis Publier.');
      // R2-6: never destroy a member's cards as a side effect of deleting a chapter, and never orphan
      // them either (R2-1d forbids a chapterless card). The user empties the chapter first — moving
      // the cards to another chapter (R2-5) or deleting them.
      const held = await tx.page.count({ where: { chapterId } });
      if (held > 0) {
        throw new ConflictException(`Ce chapitre contient ${held} carte${held > 1 ? 's' : ''}. Déplacez-les ou supprimez-les d’abord.`);
      }
      await tx.chapter.delete({ where: { id: chapterId } });
    });
    await syncWorkChapterCount(this.prisma, workId);
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  /** Same 404/403 matrix as the workspace read: unknown → 404, non-member public → 403, private → 404. */
  private async loadProjectBySlug(accountId: string, slug: string): Promise<ProjectRow> {
    const project = (await this.prisma.project.findUnique({
      where: { slug, deletedAt: null },
      include: PROJECT_GATE_INCLUDE,
    })) as unknown as ProjectRow | null;
    if (!project) throw new NotFoundException('Projet introuvable');
    assertMember(project, accountId);
    return project;
  }

  /** WRITE resolver — chapter + its project, membership AND « Écriture », enforced HERE not per-route. */
  private async loadWritableChapter(accountId: string, chapterId: string): Promise<{ chapter: ChapterRow; project: ProjectRow }> {
    const chapter = (await this.prisma.chapter.findUnique({
      where: { id: chapterId },
      select: CHAPTER_SELECT,
    })) as unknown as ChapterRow | null;
    if (!chapter) throw new NotFoundException('Chapitre introuvable');

    const project = (await this.prisma.project.findFirst({
      where: { workId: chapter.workId, deletedAt: null },
      include: PROJECT_GATE_INCLUDE,
    })) as unknown as ProjectRow | null;
    if (!project) throw new NotFoundException('Chapitre introuvable');
    assertMember(project, accountId);
    assertCanWrite(project, accountId);
    return { chapter, project };
  }

  /** B5 — one number per project. `exceptId` lets a chapter keep its own number on PATCH. */
  private async assertNumberFree(workId: string, number: number, exceptId: string | null): Promise<void> {
    const clash = (await this.prisma.chapter.findFirst({
      where: { workId, number },
      select: { id: true },
    })) as { id: string } | null;
    if (clash && clash.id !== exceptId) {
      throw new ConflictException(`Le numéro ${number} est déjà utilisé par un autre chapitre.`);
    }
  }

  /**
   * One query for every chapter's linked cards — grouped in memory, never one query per chapter.
   * R6-1a adds a SECOND fixed query (thumbnails for every linked page asset, batched by media id),
   * so the whole strip costs 2 queries whatever the number of chapters or cards.
   */
  private async loadPagesFor(chapterIds: string[]): Promise<Map<string, ChapterPageRef[]>> {
    const byChapter = new Map<string, ChapterPageRef[]>();
    if (chapterIds.length === 0) return byChapter;
    const rows = (await this.prisma.page.findMany({
      where: { chapterId: { in: chapterIds } },
      // R8-1 — slot order. `createdAt` only breaks ties (rows predating the column share position 0
      // until the backfill lands / a card is placed).
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      select: PAGE_REF_SELECT,
    })) as unknown as PageRow[];

    const mediaIds = rows.map(pageMediaId).filter((id): id is string => id !== null);
    const thumbs = mediaIds.length > 0 ? await this.assets.thumbnailUrlsByMediaId(mediaIds) : new Map();

    for (const row of rows) {
      if (!row.chapterId) continue;
      const list = byChapter.get(row.chapterId) ?? [];
      list.push(toPageRef(row, thumbs));
      byChapter.set(row.chapterId, list);
    }
    return byChapter;
  }
}

/** A chapter authored in the studio starts as a draft — publishing is PUB-1's job (the column default
 *  is `published` because DR-3 seeds reader chapters). */
function chapterData(workId: string, title: string, number: number, resume: string | null, targetPages: number) {
  return { workId, title, number, resume, targetPages, status: 'draft' as const };
}

/**
 * « planches prévues »: a positive integer. R3-2 — omitted means the standard 20, and an explicit
 * `null` (R2-7's retired "clear the target") is a 400: the column is NOT NULL, there is nothing to
 * clear to.
 */
function assertTargetPages(value: number | null | undefined): number {
  if (value === undefined) return DEFAULT_TARGET_PAGES;
  if (value === null || !Number.isInteger(value) || value <= 0) {
    throw new BadRequestException('Le nombre de planches prévues doit être un entier positif.');
  }
  return value;
}

/**
 * A `(workId, number)` collision, however Prisma chose to report it. Duck-typed so the service keeps
 * no Prisma namespace import.
 *
 * The ORM path raises **P2002**; a RAW query (R3-4's quick-create insert) raises **P2010** and hides
 * the real cause in `meta.code` as the Postgres SQLSTATE **23505** (verified live). Matching only
 * P2002 would rethrow every residual collision as the 500 R3-4 exists to remove.
 */
function isUniqueViolation(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const { code, meta } = e as { code?: string; meta?: { code?: string } };
  return code === 'P2002' || (code === 'P2010' && meta?.code === '23505');
}

function assertMember(project: ProjectRow, accountId: string): void {
  if (isMemberOf(project as never, accountId)) return;
  // A public project tells the caller it exists; a private one must not leak.
  throw new NotFoundException('Projet introuvable');
}

function assertTitle(title: string): string {
  const trimmed = (title ?? '').trim();
  if (!trimmed) throw new BadRequestException('Le titre du chapitre est obligatoire.');
  return trimmed;
}

function assertNumber(number: number): number {
  if (!Number.isInteger(number) || number < 0) {
    throw new BadRequestException('Le numéro du chapitre doit être un entier positif.');
  }
  return number;
}

/** The media backing a card's linked `page` asset, or null when it links none. */
function pageMediaId(p: PageRow): string | null {
  return p.assetLinks?.[0]?.asset?.mediaId ?? null;
}

function toPageRef(p: PageRow, thumbs: Map<string, string | null>): ChapterPageRef {
  const mediaId = pageMediaId(p);
  return {
    id: p.id,
    title: p.title,
    stage: p.stage,
    thumbnailUrl: mediaId ? (thumbs.get(mediaId) ?? null) : null,
    fileTags: (p.fileTags ?? []) as PageFileTag[],
    position: p.position,
  };
}

function toChapterDto(c: ChapterRow, projectId: string, pages: ChapterPageRef[]): ChapterDto {
  const done = pages.filter((p) => p.stage === TERMINAL_STAGE).length;
  // R2-7/R3-2: progress is done ÷ PLANNED length, through the ONE shared formula the kanban board
  // also uses (R3-3), so the server value and the board's local recomputation cannot drift.
  const progressPct = chapterProgressPct(done, c.targetPages);
  return {
    id: c.id,
    projectId,
    title: c.title,
    number: c.number,
    resume: c.resume,
    status: c.status === 'published' ? 'publie' : 'en_cours',
    progressPct,
    targetPages: c.targetPages,
    plancheCount: pages.length,
    likeCount: c.likeCount,
    pages,
    hasCover: c.hasCover,
    // The quick-create RETURNING list predates these columns → fall back to their defaults.
    coverImage: c.coverImage ?? null,
    warnings: c.warnings ?? [],
    tags: c.tags ?? [],
    endNote: c.endNote ?? null,
    publishAt: c.publishAt ? new Date(c.publishAt).toISOString() : undefined,
  };
}

const WARNING_SET = new Set<string>(CONTENT_WARNINGS);

/** Studio 5E — chapter-only warnings: CONTENT_WARNINGS only, deduped (order kept). */
function assertWarnings(list: string[]): string[] {
  for (const w of list) if (!WARNING_SET.has(w)) throw new BadRequestException(`Avertissement inconnu : ${w}`);
  return [...new Set(list)];
}

/** « Sortie annoncée »: a real 'YYYY-MM-DD' date, today or later (UTC) — or (5F « Quand ») a full ISO
 *  date + time, not already past. */
function assertPublishAt(value: string): Date {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const d = day ? new Date(`${value}T00:00:00.000Z`) : /^\d{4}-\d{2}-\d{2}T/.test(value) ? new Date(value) : new Date(NaN);
  if (Number.isNaN(d.getTime())) throw new BadRequestException('La sortie annoncée doit être une date (AAAA-MM-JJ).');
  const floor = new Date();
  if (day) floor.setUTCHours(0, 0, 0, 0);
  if (d < floor) throw new BadRequestException('La sortie annoncée ne peut pas être dans le passé.');
  return d;
}
