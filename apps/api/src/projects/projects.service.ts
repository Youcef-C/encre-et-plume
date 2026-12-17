import { BadRequestException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional, forwardRef } from '@nestjs/common';
import type {
  ArchiveProjectResponse,
  CreateProjectRequest,
  CreateProjectResponse,
  CreatorRole,
  PlancheArt,
  MyProjectItem,
  MyProjectsResponse,
  MyProjectsSummary,
  ProjectMemberRef,
  ProjectSeeking,
  ProjectStatusFilter,
  ProjectSummary,
  ProjectTypeFilter,
  ProjectVisibility,
  ProjectWorkspaceResponse,
  RevenueSplitEntry,
  SeatCounts,
  UpdateProjectInfoRequest,
  UpdateProjectInfoResponse,
  WorkspaceMember,
} from '@encre-et-plume/shared';
import {
  CATALOG_AUDIENCE_RATINGS,
  CATALOG_LANGUAGES,
  CONTENT_WARNINGS,
  GENRES,
  PAGE_STAGES,
  PROJECT_DELETION_GRACE_DAYS,
  PROJECT_RHYTHMS,
  PROJECT_VISIBILITIES,
  PROJECTS_PAGE_SIZE,
  catalogGenreLabel,
  chapterProgressPct,
  normalizeHashtags,
} from '@encre-et-plume/shared';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { snapshotSplit } from '../payments/ledger';
// Pure function, dereferenced at call time — members.service imports `isMemberOf` back from here, and
// the resulting file-level cycle is safe for exactly that reason (same pattern as assets.service).
import { GROUP_GATE_CREATORS, assertCanWrite, canManageProject, hasGroupPermission, isGroupLeader } from './members.service';
import { WORKSPACE_PAGE_INCLUDE, artCandidates, toWorkspacePage } from './pages.service';
import { AssetsService } from './assets.service';
import { createProjectConversation } from './project-conversation';
import { attachReviewStats, workStats } from './work-stats';
import { CollectionsService, buildSoutien } from '../collections/collections.service';
import { SlugService } from '../slug/slug.service';
import { MediaService } from '../media/media.service';
import { InvitationsService } from '../invitations/invitations.service';
import { CallsService } from '../calls/calls.service';
import type { ParsedMyProjectsQuery } from './parse-my-projects-query';
import { workspaceManuscripts } from './manuscript';
import { rightsStatus } from './rights';

const GENRE_IDS = new Set(GENRES.map((g) => g.id));
const DEFAULT_GENRE = 'Art'; // Work.genre is required; mirrors the collections default when no genre picked

/** CS-1 §1: Série/One Shot × type → the Work's CATALOG_FORMATS value (One-shot is type-agnostic). */
function mapFormat(type: 'manga' | 'story', format: 'serie' | 'oneshot'): string {
  if (format === 'oneshot') return 'One-shot';
  return type === 'manga' ? 'Manga' : 'Roman';
}

/** Canonical order for the two role icons (pen ✒ then brush 🖌). */
const ICON_ROLES = ['scenariste', 'dessinateur'] as const;

/**
 * A member's role icons from their profile creatorRoles (both when both are active), in canonical
 * order. Falls back to their per-project WorkCreator role when the profile declares neither.
 */
function iconRoles(creatorRoles: string[] | null | undefined, workRole: string): string[] {
  const active = ICON_ROLES.filter((r) => creatorRoles?.includes(r));
  if (active.length > 0) return active;
  return ICON_ROLES.includes(workRole as (typeof ICON_ROLES)[number]) ? [workRole] : [];
}

/** Owner's first membership role (CS-10 seam) — first creator role, else 'scenariste'. */
function firstCreatorRole(roles?: string[] | null): string {
  return roles?.find((r) => r === 'scenariste' || r === 'dessinateur') ?? 'scenariste';
}

/** "Je recherche" counters → SeatCounts, keeping only positive integer counts (trust boundary clamp). */
function seatsFromSeeking(seeking?: ProjectSeeking): SeatCounts {
  const out: SeatCounts = {};
  for (const role of ['scenariste', 'dessinateur'] as const) {
    const n = seeking?.[role];
    if (typeof n === 'number' && Number.isInteger(n) && n > 0) out[role] = Math.min(n, 5);
  }
  return out;
}

/** Maps a Project row to the picker summary; meta = "kind, genre, status" (genre omitted when null). */
export function toProjectSummary(p: {
  id: string;
  title: string;
  kind: string;
  genre: string | null;
  status: string;
  cover: string | null;
  slug?: string | null;
}): ProjectSummary {
  return {
    id: p.id,
    title: p.title,
    meta: [p.kind, p.genre, p.status].filter(Boolean).join(', '),
    cover: p.cover,
    slug: p.slug ?? null,
  };
}

const ACTIVE_STATUSES = new Set(['en cours', 'en révision']);

/** CS-12: dashboard type chip → keeps rows by `kind` (illustrations/collections) or, for series, by the
 *  emitted project `type` badge (label-insensitive so a label tweak never silently drops rows). */
function typeMatches(filter: ProjectTypeFilter, row: { kind?: string; type?: string; isOwner?: boolean }): boolean {
  switch (filter) {
    case 'tous':
      return true;
    case 'collections':
      return row.kind === 'collection';
    case 'illustrations':
      return row.kind === 'illustration';
    case 'manga':
      return row.kind === 'project' && (row.type ?? '').toLowerCase().startsWith('manga');
    case 'histoire':
      return row.kind === 'project' && (row.type ?? '').toLowerCase().startsWith('histoire');
    case 'collaborations':
      // Projects the caller collaborates on but does not own (member via WorkCreator).
      return row.kind === 'project' && row.isOwner === false;
    case 'studio':
      // Studio 3A: projects + collections (the illustrations query is skipped upstream anyway).
      return row.kind !== 'illustration';
    default:
      return true;
  }
}

/** CS-12: dashboard status chip → the concrete Project.status values it matches. Status is series-only;
 *  a null-status row (illustration/collection) matches only "tous". */
function statusMatches(filter: ProjectStatusFilter, status: string | null): boolean {
  if (filter === 'tous') return true;
  if (status === null) return false;
  switch (filter) {
    case 'en-cours':
      return ACTIVE_STATUSES.has(status);
    case 'en-pause':
      return status === 'en pause';
    case 'publies':
      // CS-1 §11: a published one-shot reads "terminé" — the "publies" chip matches both.
      return status === 'publié' || status === 'terminé';
    default:
      return true; // 'tous'
  }
}

type InviteeAccount = { id: string; displayName: string; profile: { creatorRoles: string[] } | null };
type InviteeRow = { status: string; toUser: InviteeAccount | null; fromUser: InviteeAccount };
type OwnerRow = { id: string; displayName: string; profile: { creatorRoles: string[] } | null };

/**
 * CS-1 seam extended for CS-12 ("Mes projets"). The legacy `scope='projects'` path is byte-for-byte
 * the old MC-3/MC-4 picker (single owner-scoped query → bare ProjectSummary). The `scope='all'` path
 * folds the caller's illustration collections (reusing CollectionsService.getMine) into a merged,
 * searchable, status-filtered, paginated dashboard listing with a derived summary.
 */
@Injectable()
export class ProjectsService {
  private readonly logger = new Logger(ProjectsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly collections: CollectionsService,
    private readonly slug: SlugService,
    private readonly media: MediaService,
    private readonly invitations: InvitationsService,
    private readonly calls: CallsService,
    // Chemin de fer artwork goes through CS-3's ONE public/signed resolution. forwardRef: assets.service
    // imports isMemberOf from this file. Optional for the direct-construction specs.
    @Optional() @Inject(forwardRef(() => AssetsService)) private readonly assets?: AssetsService,
  ) {}

  /**
   * CS-1 POST /projects — the "Nouveau projet" wizard (manga/histoire). Creates the Project AND its
   * seeded Work/œuvre in ONE $transaction, sharing one unique slug (so /projet/{slug} and
   * /oeuvre/{slug} resolve). Œuvre metadata → Work (unpublished at creation); workspace/collab →
   * Project. Side effects (MC-3 invites, MC-4 call, contest link, raw Soutien) run after the tx;
   * a side-effect failure never rolls back the created project.
   */
  /** `within` runs the caller's own writes in the SAME transaction (CS-12 « Importer »: chapter 1 and its job), so
   *  the project exists only if they commit too. */
  async create(
    accountId: string,
    dto: CreateProjectRequest,
    within?: (tx: Prisma.TransactionClient, created: { projectId: string; workId: string; slug: string }) => Promise<void>,
  ): Promise<CreateProjectResponse> {
    const title = (dto.title ?? '').trim();
    if (!title) throw new BadRequestException('Un titre est requis');

    const type = dto.type;
    const format = dto.format ?? 'serie';
    const visibility = dto.visibility ?? 'prive';
    const audienceRating = dto.audienceRating ?? 'Tous publics';

    const genreLabel = dto.genre ? this.resolveGenreLabel(dto.genre) : null;
    const themeLabels = (dto.themes ?? []).map((id) => this.resolveGenreLabel(id));

    const invites = [...new Set(dto.invites ?? [])];
    this.assertRevenueSplit(dto.revenueSplit, new Set([accountId, ...invites]));

    const contestId = await this.collections.resolveContestId(dto.contestId ?? undefined);
    const soutien = buildSoutien(dto);

    const owner = await this.prisma.account.findUnique({
      where: { id: accountId },
      select: { profile: { select: { creatorRoles: true } } },
    });
    const ownerRole = firstCreatorRole(owner?.profile?.creatorRoles);

    const coverUrl = dto.cover?.mediaId ? await this.resolveCover(accountId, dto.cover.mediaId) : null;
    const slug = await this.uniqueProjectAndWorkSlug(this.slug.slugify(title) || 'projet');
    const goals = dto.goals ?? [];

    const { project, workId } = await this.prisma.$transaction(async (tx) => {
      const work = await tx.work.create({
        data: {
          slug,
          title,
          format: mapFormat(type, format),
          genre: genreLabel ?? DEFAULT_GENRE,
          themes: themeLabels,
          synopsis: dto.synopsis ?? null,
          hashtags: normalizeHashtags(dto.hashtags ?? []),
          audienceRating,
          publishedAt: null, // unpublished at creation — PUB-1/CS-9 publish later
          coverImage: coverUrl,
          contestId: contestId ?? null,
          soutien: (soutien ?? undefined) as never, // Prisma Json input
        },
      });
      // CS-10: owner is the order-0 WorkCreator AND the group leader holding the whole revenue split
      // (explicit, not default-reliant — every group keeps ≥1 leader and a 100 % total).
      await tx.workCreator.create({
        data: { workId: work.id, accountId, role: ownerRole, order: 0, groupRole: 'leader', sharePct: 100 },
      });
      // MR-1: the project's first RevenueSplit version (owner 100 %), so every later earning finds the
      // split in force when it was earned.
      await snapshotSplit(tx, 'project', work.id);
      for (let i = 0; i < goals.length; i++) {
        await tx.fundingGoal.create({
          data: { workId: work.id, title: goals[i].title, targetCents: goals[i].targetCents, currentCents: 0, order: i },
        });
      }
      const project = await tx.project.create({
        data: {
          ownerId: accountId,
          title,
          kind: type === 'manga' ? 'Manga' : 'Histoire (illustrée)',
          genre: genreLabel, // null when no genre picked (picker meta line)
          status: 'en cours',
          cover: coverUrl,
          slug,
          workId: work.id,
          visibility,
        },
      });
      // R2-1a: the project's Discussion thread is provisioned WITH the project, so it is listed in
      // every member's Messages widget from day one instead of appearing only once somebody opens
      // the Discussion tab (review BLK-3).
      await createProjectConversation(tx as never, { id: project.id, title, ownerId: accountId });
      if (within) await within(tx, { projectId: (project as { id: string }).id, workId: work.id, slug });
      return { project: project as { id: string }, workId: work.id };
    });

    await this.seedSideEffects(accountId, project.id, title, dto, invites);
    return { id: project.id, slug, workId, title };
  }

  /** F-20 id → fr label; unknown id → 400 (never trust a client genre value). */
  private resolveGenreLabel(id: string): string {
    if (!GENRE_IDS.has(id)) throw new BadRequestException('Genre invalide');
    return catalogGenreLabel(id);
  }

  /** revenueSplit must total 100 % and only reference the owner or an invitee (400 otherwise). */
  private assertRevenueSplit(split: RevenueSplitEntry[] | undefined, memberIds: Set<string>): void {
    if (!split || split.length === 0) return;
    if (split.reduce((s, r) => s + r.pct, 0) !== 100) {
      throw new BadRequestException('Le partage des revenus doit totaliser 100 %.');
    }
    for (const r of split) {
      if (!memberIds.has(r.accountId)) throw new BadRequestException('Le partage des revenus inclut un membre inconnu.');
    }
  }

  private resolveCover(accountId: string, mediaId: string): Promise<string> {
    return resolveCoverMedia(this.media, accountId, mediaId);
  }

  private uniqueProjectAndWorkSlug(base: string): Promise<string> {
    return uniqueProjectAndWorkSlug(this.prisma, base);
  }

  /**
   * CS-1 side effects (post-transaction, best-effort). Each is isolated so one failure never rolls
   * back the project nor blocks the others. MR/CS-10 normalization is deferred — Soutien is already
   * persisted raw on the Work inside the transaction.
   */
  private async seedSideEffects(
    ownerId: string,
    projectId: string,
    title: string,
    dto: CreateProjectRequest,
    invites: string[],
  ): Promise<void> {
    if (invites.length > 0) {
      try {
        await this.invitations.create(ownerId, { toUsers: invites, projectId });
      } catch (e) {
        this.logger.error(`CS-1 invite fan-out failed for project ${projectId}: ${(e as Error).message}`);
      }
    }
    const seats = seatsFromSeeking(dto.seeking);
    if (Object.keys(seats).length > 0) {
      try {
        const genreIds = [dto.genre, ...(dto.themes ?? [])].filter((g): g is string => !!g);
        await this.calls.seedFromProject(ownerId, { projectId, title, seats, genres: genreIds, description: dto.synopsis ?? '' });
      } catch (e) {
        this.logger.error(`CS-1 call seed failed for project ${projectId}: ${(e as Error).message}`);
      }
    }
  }

  async getMine(accountId: string, query?: ParsedMyProjectsQuery): Promise<MyProjectsResponse> {
    if (!query || query.scope === 'projects') return this.legacyPicker(accountId);
    return this.dashboard(accountId, query);
  }

  // ponytail: single owner-scoped query — MC-3/MC-4 picker path. Additively carries slug/kind/type so
  // the CS-2 workspace project switcher can list ALL of the owner's manga/roman projects (every Project
  // row is a manga/roman — illustrations/collections are separate models — so no type filtering here).
  private async legacyPicker(accountId: string): Promise<MyProjectsResponse> {
    const rows = await this.prisma.project.findMany({
      // Archived projects are « hors ligne »: never offered by the pickers (invite, calls, Studio bar).
      where: { ownerId: accountId, archivedAt: null, deletedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    return {
      items: rows.map((p) => ({
        ...toProjectSummary(p),
        slug: p.slug,
        kind: 'project' as const,
        type: p.kind, // display label, e.g. "Manga" / "Histoire"
        status: p.status,
      })),
    };
  }

  private async dashboard(accountId: string, query: ParsedMyProjectsQuery): Promise<MyProjectsResponse> {
    // Studio 3A: the active list and the « Archivés » list are two calls on the same pipeline.
    // Collections and standalone illustrations have no archive column → active list only.
    const deleted = query.deleted === true;
    const archived = !deleted && query.archived === true;
    // CS-12: the title search runs in each query; a type filter loads only the rows it can show.
    const title = query.q ? { title: { contains: query.q, mode: 'insensitive' as const } } : {};
    const wants = (...types: ProjectTypeFilter[]) => types.includes(query.type);
    const [projects, owner, collections, illustrations] = await Promise.all([
      !wants('tous', 'manga', 'histoire', 'collaborations', 'studio') ? [] : this.prisma.project.findMany({
        // CS-12 bugfix: owned OR member (a WorkCreator on the linked Work — e.g. after accepting a
        // collaboration invite). SQL OR never duplicates a Project row; the loop dedupes by id anyway.
        where: deleted
          ? // CS-16: the soft-deleted projects the caller leads (owner, leader or co-leader), until the purge; members see them gone.
            {
              deletedAt: { not: null },
              OR: [{ ownerId: accountId }, { work: { creators: { some: { accountId, retiredAt: null, groupRole: { in: ['leader', 'coleader'] } } } } }],
              ...title,
            }
          : {
              deletedAt: null,
              archivedAt: archived ? { not: null } : null,
              OR: [{ ownerId: accountId }, { work: { creators: { some: { accountId, retiredAt: null } } } }],
              ...title,
            },
        include: {
          // CS-1 §11: the linked œuvre drives the "terminé" status for a published one-shot.
          // 3A: creators carry the CS-10 gate columns → memberCount + canManage / canWrite per row.
          work: { select: { format: true, slug: true, publishedAt: true, readCount: true, likeCount: true, favoriteCount: true, creators: GROUP_GATE_CREATORS } },
          owner: { select: { id: true, displayName: true, profile: { select: { creatorRoles: true } } } },
          invitations: {
            where: { status: 'accepted' },
            include: {
              toUser: { select: { id: true, displayName: true, profile: { select: { creatorRoles: true } } } },
              // MC-3 Mode B: an accepted join request's sender is the one who joined.
              fromUser: { select: { id: true, displayName: true, profile: { select: { creatorRoles: true } } } },
            },
          },
        },
      }),
      this.prisma.account.findUnique({ where: { id: accountId }, select: { id: true, displayName: true, profile: { select: { creatorRoles: true } } } }),
      archived || deleted || !wants('tous', 'collections', 'studio') ? [] : this.collections.getMine(accountId, query.q),
      // Illustrations: owned, private/unpublished included (owner view). In the `illustrations` view we
      // want EVERY illustration as a flat row (drop the membership filter); in every other view only the
      // UNCOLLECTED ones (collected ones already surface via their collection row — no double-count).
      archived || deleted || !wants('tous', 'illustrations')
        ? []
        : this.prisma.illustration.findMany({
            where:
              query.type === 'illustrations'
                ? { artistId: accountId, ...title }
                : { artistId: accountId, collections: { none: {} }, ...title },
            orderBy: [{ publishedAt: 'desc' }, { id: 'asc' }],
          }),
    ]);

    const ownerRef: ProjectMemberRef = {
      id: accountId,
      name: owner?.displayName ?? '',
      role: firstRole(owner?.profile?.creatorRoles),
      self: true,
    };

    type Row = MyProjectItem & { _createdAt: number; _workId?: string; _workPublished?: boolean };
    const rows: Row[] = [];

    const seen = new Set<string>();
    for (const p of projects as unknown as Array<Record<string, unknown> & { invitations: InviteeRow[]; owner: OwnerRow | null }>) {
      const projectId = p['id'] as string;
      if (seen.has(projectId)) continue; // ponytail: SQL OR never dups, but guard the merged set anyway
      seen.add(projectId);
      const ownerId = p['ownerId'] as string;
      const isOwner = ownerId === accountId;
      // Members: the ACTUAL project owner first (self when the caller owns it), then accepted invitees
      // (self when an invitee is the caller — the collaboration path that lands them on this dashboard).
      const projectOwnerRef: ProjectMemberRef = {
        id: ownerId,
        name: p.owner?.displayName ?? '',
        role: firstRole(p.owner?.profile?.creatorRoles),
        self: isOwner,
      };
      const members: ProjectMemberRef[] = [
        projectOwnerRef,
        ...p.invitations
          .filter((inv) => inv.status === 'accepted')
          .map((inv) => inv.toUser ?? inv.fromUser)
          .map((u) => ({
            id: u.id,
            name: u.displayName,
            role: firstRole(u.profile?.creatorRoles),
            self: u.id === accountId,
          })),
      ];
      const nextReleaseAt = p['nextReleaseAt'] as Date | null;
      // CS-1 §11: a published one-shot (linked Work format 'One-shot' + publishedAt set) reads "terminé".
      const work = p['work'] as
        | { format: string; slug?: string | null; publishedAt: Date | null; readCount: number; likeCount: number; favoriteCount: number; creators?: { accountId: string; groupRole: string; permissions: string[] }[] }
        | null;
      const gate = { ownerId, work: { creators: work?.creators ?? [] } };
      const archivedAt = p['archivedAt'] as Date | null | undefined;
      const deletedAt = p['deletedAt'] as Date | null | undefined;
      const status =
        work?.format === 'One-shot' && work.publishedAt !== null ? 'terminé' : (p['status'] as string);
      rows.push({
        ...toProjectSummary(p as never),
        slug: (p['slug'] as string | null) ?? null,
        workSlug: work?.publishedAt ? (work.slug ?? null) : null, // the public /oeuvre page, once the œuvre is published
        type: p['kind'] as string,
        status,
        isOwner,
        members,
        step: (p['step'] as string | null) ?? null,
        nextReleaseAt: nextReleaseAt ? nextReleaseAt.toISOString() : null,
        kind: 'project',
        illustrationCount: null,
        stats: work ? workStats(work) : undefined,
        // 3A: the per-card stats are attached after the page slice (attachStudioStats).
        memberCount: new Set([ownerId, ...gate.work.creators.map((c) => c.accountId)]).size,
        archivedAt: archivedAt ? archivedAt.toISOString() : null,
        ...(deletedAt && { deletedAt: deletedAt.toISOString(), purgeAt: new Date(deletedAt.getTime() + PROJECT_DELETION_GRACE_DAYS * 86_400_000).toISOString() }),
        canManage: canManageProject(gate, accountId),
        canWrite: hasGroupPermission(gate, accountId, 'ecriture'),
        _createdAt: (p['createdAt'] as Date).getTime(),
        _workId: p['workId'] as string,
        _workPublished: !!work?.publishedAt,
      });
    }

    for (const c of collections) {
      rows.push({
        id: c.id,
        title: c.title,
        meta: `${c.count} illustration${c.count === 1 ? '' : 's'}`,
        cover: c.cover,
        slug: c.slug, // Work slug → FE builds Voir /oeuvre/{slug}
        type: 'Illustration(s)',
        // Status is series-only — collections/illustrations have no lifecycle state on Work, so null
        // (not "en cours"). They match only the "tous" status chip and never count toward summary.active.
        status: null,
        isOwner: true, // collections are always the caller's own
        members: [ownerRef],
        step: null,
        nextReleaseAt: null,
        kind: 'collection',
        illustrationCount: c.count,
        stats: c.stats,
        // 3A: a collection is published on creation and has no production pipeline → complete + online.
        ...doneRow(c.count, true),
        _createdAt: c.createdAt?.getTime() ?? Date.now(),
      });
    }

    for (const il of illustrations as unknown as Array<{
      id: string;
      title: string;
      image: string | null;
      createdAt: Date;
      publishedAt?: Date | null;
    }>) {
      rows.push({
        id: il.id,
        title: il.title,
        meta: '', // no natural meta line for a lone illustration; FE composes "Solo · vous" from members
        cover: il.image,
        slug: null, // no workspace/collection route for a standalone illustration
        type: 'illustration',
        status: null, // series-only status; standalone illustrations carry none
        isOwner: true, // standalone illustrations are always the caller's own
        members: [ownerRef],
        step: null,
        nextReleaseAt: null,
        kind: 'illustration',
        illustrationCount: null,
        ...doneRow(1, !!il.publishedAt),
        _createdAt: il.createdAt.getTime(),
      });
    }

    // ponytail: in-memory merge/filter — owner-scoped lists are tiny by construction; move to SQL if a
    // creator ever owns hundreds of projects+collections.
    const summary = deriveSummary(rows);

    const filtered = rows.filter((r) => statusMatches(query.status, r.status ?? null) && typeMatches(query.type, r));
    if (query.sort === 'titre') {
      filtered.sort((a, b) => a.title.localeCompare(b.title, 'fr'));
    } else {
      // « activité » = the latest card change of a project, else its creation (one grouped query).
      const lastChange = new Map<string, number>();
      if (query.sort !== 'creation') {
        const projectIds = filtered.filter((r) => r.kind === 'project').map((r) => r.id);
        const maxes = projectIds.length
          ? await this.prisma.page.groupBy({ by: ['projectId'], where: { projectId: { in: projectIds } }, _max: { updatedAt: true } })
          : [];
        for (const m of maxes) if (m._max.updatedAt) lastChange.set(m.projectId, m._max.updatedAt.getTime());
      }
      const key = (r: Row) => Math.max(r._createdAt, lastChange.get(r.id) ?? 0);
      filtered.sort((a, b) => key(b) - key(a));
    }

    const total = filtered.length;
    const start = (query.page - 1) * PROJECTS_PAGE_SIZE;
    const slice = filtered.slice(start, start + PROJECTS_PAGE_SIZE);
    await this.attachStudioStats(accountId, slice.filter((r) => r.kind === 'project'));
    await attachReviewStats(this.prisma, slice);
    const items = slice.map(strip);

    return { items, total, page: query.page, pageSize: PROJECTS_PAGE_SIZE, summary };
  }

  /**
   * Studio 3A — the « Ce que tu produis » columns for ONE page of project rows: card counts, « N chez
   * toi », the chapter in production and what is online. Three batched queries for the whole page
   * (never per row); rows mutate in place.
   */
  private async attachStudioStats(
    accountId: string,
    rows: Array<MyProjectItem & { _workId?: string; _workPublished?: boolean }>,
  ): Promise<void> {
    if (rows.length === 0) return;
    const ids = rows.map((r) => r.id);
    const terminal = PAGE_STAGES[PAGE_STAGES.length - 1];
    const [stages, assignees, chapters] = await Promise.all([
      this.prisma.page.groupBy({ by: ['projectId', 'chapterId', 'stage'], where: { projectId: { in: ids } }, _count: { _all: true } }),
      // « La main » = the FIRST assignee (studio D3). Only cards still in flight that the caller is on
      // can be « chez toi »; every assignee of those cards comes back so the first one can be picked.
      this.prisma.pageAssignee.findMany({
        where: { page: { projectId: { in: ids }, stage: { not: terminal }, assignees: { some: { userId: accountId } } } },
        select: { pageId: true, userId: true, page: { select: { projectId: true } } },
        orderBy: { assignedAt: 'asc' },
      }),
      this.prisma.chapter.findMany({
        where: { workId: { in: rows.map((r) => r._workId!).filter(Boolean) } },
        select: { id: true, workId: true, number: true, title: true, status: true, publishAt: true },
        orderBy: { number: 'asc' },
      }),
    ]);

    const holder = new Map<string, { userId: string; projectId: string }>();
    for (const a of assignees) if (!holder.has(a.pageId)) holder.set(a.pageId, { userId: a.userId, projectId: a.page.projectId });
    const now = Date.now();

    for (const r of rows) {
      const mine = stages.filter((g) => g.projectId === r.id);
      r.pageCount = mine.reduce((n, g) => n + g._count._all, 0);
      r.validatedCount = mine.filter((g) => g.stage === terminal).reduce((n, g) => n + g._count._all, 0);
      r.heldByMe = [...holder.values()].filter((h) => h.projectId === r.id && h.userId === accountId).length;
      const chs = chapters.filter((c) => c.workId === r._workId);
      // Same rule as the Studio's `defaultChapter`: the first chapter still in production (no card yet,
      // or a card not validated), else the last — so the row names the chapter « Ouvrir » lands on.
      const inProduction = chs.find((c) => {
        const cards = mine.filter((g) => g.chapterId === c.id);
        return cards.length === 0 || cards.some((g) => g.stage !== terminal);
      });
      const current = inProduction ?? chs[chs.length - 1];
      // A chapter is online only when it is published AND the œuvre itself is in the catalog.
      const isOnline = (c: (typeof chs)[number]) => !!r._workPublished && c.status === 'published' && c.publishAt.getTime() <= now;
      const onlineChs = chs.filter(isOnline);
      r.currentChapter = current ? { number: current.number, title: current.title } : null;
      r.publishedChapter = onlineChs.length ? onlineChs[onlineChs.length - 1].number : null;
      r.online = r.publishedChapter !== null;
      r.readyToPublish = r.pageCount > 0 && r.validatedCount === r.pageCount && !!current && !isOnline(current);
    }
  }

  /** Studio 3A — leadership (owner ∪ leader ∪ co-leader) archives / restores; still editable while archived. */
  async setArchived(accountId: string, slug: string, archive: boolean): Promise<ArchiveProjectResponse> {
    const project = await this.resolveMemberProject(accountId, slug);
    if (!canManageProject(project as never, accountId)) {
      throw new ForbiddenException('Seuls les responsables du projet peuvent l’archiver ou le restaurer.');
    }
    const archivedAt = archive ? (project.archivedAt ?? new Date()) : null;
    // « Archivés · hors ligne »: every public listing filters on Work.publishedAt, so archiving clears
    // it and parks the date on the project; restoring puts the SAME date back (catalogue order kept).
    // Re-archiving an archived project leaves the parked date alone.
    const work = project.work as { id: string; publishedAt?: Date | null };
    const parked = (project as { archivedPublishedAt?: Date | null }).archivedPublishedAt ?? null;
    await this.prisma.$transaction(async (tx) => {
      if (archive) {
        if (project.archivedAt) {
          await tx.project.update({ where: { id: project.id }, data: { archivedAt } });
          return;
        }
        await tx.project.update({ where: { id: project.id }, data: { archivedAt, archivedPublishedAt: work.publishedAt ?? null } });
        if (work.publishedAt) await tx.work.update({ where: { id: work.id }, data: { publishedAt: null } });
      } else {
        await tx.project.update({ where: { id: project.id }, data: { archivedAt: null, archivedPublishedAt: null } });
        if (parked) await tx.work.update({ where: { id: work.id }, data: { publishedAt: parked } });
      }
    });
    return { archivedAt: archivedAt ? archivedAt.toISOString() : null };
  }

  // ── CS-2: project workspace "Espace projet" ────────────────────────────────

  /**
   * GET /projects/:slug — the full workspace payload. Members (owner or a WorkCreator on the
   * linked Work) get the full read; a non-member gets a read-only payload ONLY when the project is
   * public — private/invitation projects 404 for non-members (no existence leak).
   */
  async getWorkspace(accountId: string, slug: string): Promise<ProjectWorkspaceResponse> {
    const project = await this.prisma.project.findUnique({
      where: { slug, deletedAt: null },
      include: {
        work: {
          include: {
            creators: {
              orderBy: { order: 'asc' },
              include: {
                account: {
                  select: { id: true, displayName: true, avatar: true, profile: { select: { creatorRoles: true } } },
                },
              },
            },
            // Studio 5F « Dernière publication · N planches » — the reader pages, counted in the same read.
            chapters: { orderBy: { number: 'asc' }, include: { _count: { select: { pages: true } } } },
          },
        },
        // R8-1 — slot order, so the board's columns and the Chapitres strip agree on placement.
        pages: { orderBy: [{ position: 'asc' }, { createdAt: 'asc' }], include: WORKSPACE_PAGE_INCLUDE },
        labels: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!project) throw new NotFoundException('Projet introuvable');

    const work = project.work;
    // Every credited creator is loaded (5C « Crédits affichés » keeps retired ones — a credit is never
    // removed), but membership, the team and every permission read CURRENT rows only.
    const gate = { ownerId: project.ownerId, work: { creators: work.creators.filter((c) => !c.retiredAt) } };
    const isOwner = project.ownerId === accountId;
    const isMember = isMemberOf(gate, accountId);
    if (!isMember && project.visibility !== 'public') throw new NotFoundException('Projet introuvable');

    const toMember = (c: (typeof work.creators)[number]): WorkspaceMember => ({
      accountId: c.accountId,
      displayName: c.account.displayName,
      avatar: c.account.avatar,
      // Show every active profile role (both icons if the user is scénariste AND dessinateur);
      // fall back to this member's WorkCreator role when the profile declares none.
      roles: iconRoles(c.account.profile?.creatorRoles, c.role),
      role: c.role, // Studio 5C « Crédits affichés »: the credit on THIS work
    });
    const members = gate.work.creators.map(toMember);

    // Studio 6A/6B — a novel's chapters carry their own stage / la main / signes (2 queries, novels only).
    const { novel, byChapter } = await workspaceManuscripts(this.prisma, project, work);
    // CS-11 « Avant de publier »: the members still to accept the rights in force (the server gate re-checks).
    const rightsPending = isMember ? (await rightsStatus(this.prisma, work.id)).pending.length : 0;
    // Chemin de fer artwork: each planche's drawings (best first) rode the read above; ONE batched F-10
    // resolution for the whole project signs only the file each tile draws. Members only: project files
    // are member-gated (CS-3), never signed for a visitor.
    const art: (PlancheArt | null)[] =
      isMember && this.assets ? await this.assets.stripArt(project.pages.map((p) => artCandidates(p as never).map((a) => a.mediaId!))) : [];
    return {
      id: project.id,
      slug: project.slug ?? slug,
      workSlug: work.slug,
      workId: work.id,
      title: work.title,
      synopsis: work.synopsis ?? '',
      hashtags: work.hashtags,
      collabOpen: project.collabOpen,
      complete: work.complete,
      format: work.format,
      visibility: project.visibility as ProjectVisibility,
      cover: work.coverImage ?? null,
      members,
      credits: work.creators.map(toMember),
      rightsPending,
      // CS-7 R2-7/R2-8b: the chip row draws the same progress the Chapitres tab reports, so derive it
      // here from the pages ALREADY loaded above (no extra query, no N+1).
      chapters: work.chapters.map((c) => ({
        id: c.id,
        number: c.number,
        title: c.title,
        status: c.status,
        // DB pass 2026-08-02 — derived, like `progressPct` right below and from the SAME already-loaded
        // cards. In the studio « planches » means the chapter's board cards (what CS-7's Chapitres tab
        // counts), not the reader's `Planche` rows; the stored column that used to feed this was never
        // written by anything and has been dropped.
        plancheCount: project.pages.filter((p) => p.chapterId === c.id).length,
        targetPages: c.targetPages,
        progressPct: workspaceChapterProgress(c.targetPages, project.pages as { chapterId: string; stage: string }[], c.id),
        // Studio 5E « La fiche du chapitre » — columns of the row already loaded.
        resume: c.resume,
        coverImage: c.coverImage,
        warnings: c.warnings,
        tags: c.tags,
        endNote: c.endNote,
        publishAt: c.publishAt?.toISOString(), // NOT NULL in the DB; `?.` keeps partial test rows readable
        hasCover: c.hasCover, // Studio 1E — the CS-6 « Couverture » toggle lives in the table de montage
        // Studio 5F « Mise en ligne » — the release options + the reader pages already online.
        premium: c.premium,
        allowComments: c.allowComments,
        allowOffline: c.allowOffline,
        readingVersion: c.readingVersion,
        readerPageCount: (c as { _count?: { pages: number } })._count?.pages ?? 0,
        onlineAt: c.status === 'published' ? (c.onlineAt?.toISOString() ?? null) : null,
        firstPublishedAt: c.firstPublishedAt?.toISOString() ?? null,
        manuscript: byChapter?.get(c.id) ?? null,
      })),
      pages: project.pages.map((p, i) => ({ ...toWorkspacePage(p as never), art: art[i] ?? null })),
      labels: project.labels.map((l) => ({ id: l.id, name: l.name, color: l.color })),
      // CS-10 B-4: the Fichiers panel offers upload/version/delete, all « Écriture »-gated server-side.
      // Ship the viewer's answer so the UI can disable them instead of dead-ending on a 403.
      // `canManage` (leader ∪ co-leader ∪ owner) is the leadership half of the D-1 card-delete rule —
      // the FE pairs it with each card's `createdById`. Never a substitute for the server gate.
      viewer: {
        isMember,
        isOwner,
        canWrite: hasGroupPermission(gate as never, accountId, 'ecriture'),
        canManage: canManageProject(gate as never, accountId),
        isLeader: isGroupLeader(gate as never, accountId),
        // CS-19: « Fusion » — integrate / reject proposed versions, pick the active one.
        canMerge: hasGroupPermission(gate as never, accountId, 'fusion'),
      },
      // Studio 5C « La fiche publique » — Project + Work columns already loaded by this one read.
      altTitle: project.altTitle,
      rhythm: project.rhythm,
      warnings: project.warnings,
      genre: work.genre,
      audienceRating: work.audienceRating,
      language: work.language,
      readCount: work.readCount,
      favoriteCount: work.favoriteCount,
      novel,
      targetChars: project.targetChars ?? null,
    };
  }

  /**
   * PATCH /projects/:slug — debounced field-level auto-save. Members only (owner or WorkCreator);
   * a non-member who could at least read it (public) gets 403, otherwise 404 (no leak). `title` writes
   * BOTH Project and Work so cards/catalog (Work) and the dashboard (Project) never drift; `cover`
   * takes an F-10 media reference (never bytes) and writes the resolved URL to Work.coverImage +
   * Project.cover.
   */
  async updateInfo(accountId: string, slug: string, body: UpdateProjectInfoRequest): Promise<UpdateProjectInfoResponse> {
    // CS-10 D-2 (inferred extension): editing the project's title/synopsis/cover is project content, so
    // it resolves through the WRITE resolver. The user's decision named cards; this route is the same
    // bug class and is recorded in the notes as inferred.
    const project = await this.resolveWritableProject(accountId, slug);
    const work = project.work!; // the resolver guarantees a linked Work (else it 404s)

    const workUpdate: Record<string, unknown> = {};
    const projectUpdate: Record<string, unknown> = {};

    if (body.title !== undefined) {
      const t = body.title.trim();
      if (!t) throw new BadRequestException('Un titre est requis');
      workUpdate.title = t;
      projectUpdate.title = t;
    }
    if (body.synopsis !== undefined) workUpdate.synopsis = body.synopsis;
    if (body.hashtags !== undefined) workUpdate.hashtags = normalizeHashtags(body.hashtags);
    if (body.collabOpen !== undefined) {
      // MC-3 Mode B: who may ask to join the group is a leadership decision, like who can see the project.
      if (!canManageProject(project as never, accountId)) {
        throw new ForbiddenException('Seule la direction du groupe peut ouvrir le projet aux demandes de collaboration.');
      }
      projectUpdate.collabOpen = body.collabOpen;
    }
    if (body.complete !== undefined) {
      if (work.format === 'Illustration(s)') throw new BadRequestException('Une collection d’illustrations n’a pas de statut d’avancement');
      // A published one-shot is always Terminé, whatever the client sends.
      workUpdate.complete = work.format === 'One-shot' && work.publishedAt ? true : body.complete;
    }
    if (body.cover !== undefined) {
      const url = body.cover === null ? null : await this.resolveCover(accountId, body.cover.mediaId);
      workUpdate.coverImage = url;
      projectUpdate.cover = url;
    }
    // ── Studio 5C « La fiche publique » ──
    if (body.altTitle !== undefined) projectUpdate.altTitle = body.altTitle?.trim() ? body.altTitle.trim() : null;
    if (body.rhythm !== undefined) {
      if (body.rhythm !== null && !(PROJECT_RHYTHMS as readonly string[]).includes(body.rhythm)) {
        throw new BadRequestException('Rythme invalide');
      }
      projectUpdate.rhythm = body.rhythm;
    }
    if (body.warnings !== undefined) {
      const bad = body.warnings.find((w) => !(CONTENT_WARNINGS as readonly string[]).includes(w));
      if (bad !== undefined) throw new BadRequestException(`Avertissement inconnu : ${bad}`);
      projectUpdate.warnings = [...new Set(body.warnings)];
    }
    if (body.genre !== undefined) {
      // Genre / Public / Langue live on the Work (catalog facets, DR-10 gating) — written through.
      workUpdate.genre = this.resolveGenreLabel(body.genre);
      projectUpdate.genre = workUpdate.genre;
    }
    if (body.audienceRating !== undefined) {
      if (!(CATALOG_AUDIENCE_RATINGS as readonly string[]).includes(body.audienceRating)) throw new BadRequestException('Public invalide');
      workUpdate.audienceRating = body.audienceRating;
    }
    if (body.language !== undefined) {
      if (!(CATALOG_LANGUAGES as readonly string[]).includes(body.language)) throw new BadRequestException('Langue invalide');
      workUpdate.language = body.language;
    }
    if (body.visibility !== undefined) {
      if (!(PROJECT_VISIBILITIES as readonly string[]).includes(body.visibility)) throw new BadRequestException('Visibilité invalide');
      // Who can SEE the project is a leadership decision (owner / leader / co-leader), not « Écriture ».
      if (!canManageProject(project as never, accountId)) {
        throw new ForbiddenException('Seule la direction du groupe peut changer la visibilité.');
      }
      projectUpdate.visibility = body.visibility;
    }

    const ops = [];
    if (Object.keys(workUpdate).length > 0) ops.push(this.prisma.work.update({ where: { id: work.id }, data: workUpdate }));
    if (Object.keys(projectUpdate).length > 0) ops.push(this.prisma.project.update({ where: { id: project.id }, data: projectUpdate }));
    if (ops.length > 0) await this.prisma.$transaction(ops);

    return {
      title: (projectUpdate.title as string) ?? work.title,
      synopsis: (workUpdate.synopsis as string | undefined) ?? work.synopsis ?? '',
      hashtags: (workUpdate.hashtags as string[] | undefined) ?? work.hashtags,
      collabOpen: (projectUpdate.collabOpen as boolean | undefined) ?? project.collabOpen,
      complete: (workUpdate.complete as boolean | undefined) ?? work.complete,
      cover: 'coverImage' in workUpdate ? (workUpdate.coverImage as string | null) : work.coverImage ?? null,
      altTitle: 'altTitle' in projectUpdate ? (projectUpdate.altTitle as string | null) : project.altTitle,
      rhythm: 'rhythm' in projectUpdate ? (projectUpdate.rhythm as string | null) : project.rhythm,
      warnings: (projectUpdate.warnings as string[] | undefined) ?? project.warnings,
      genre: (workUpdate.genre as string | undefined) ?? work.genre,
      audienceRating: (workUpdate.audienceRating as string | undefined) ?? work.audienceRating,
      language: (workUpdate.language as string | undefined) ?? work.language,
      visibility: ((projectUpdate.visibility as string | undefined) ?? project.visibility) as ProjectVisibility,
    };
  }

  /** READ resolver — a project the caller is a member of. Unknown → 404; non-member public → 403;
   *  non-member private → 404 (no existence leak). Membership ONLY: calling this on a write path is
   *  the deliberate opt-out; writes use `resolveWritableProject`. */
  private async resolveMemberProject(accountId: string, slug: string) {
    const project = await this.prisma.project.findUnique({
      where: { slug, deletedAt: null },
      // CS-10 D-2: always the shared gate select — a resolver that cannot see the permission columns
      // cannot gate, which is precisely how B-4 happened.
      include: { work: { include: { creators: GROUP_GATE_CREATORS } } },
    });
    if (!project) throw new NotFoundException('Projet introuvable');
    if (!isMemberOf(project, accountId)) {
      if (project.visibility === 'public') throw new ForbiddenException('Réservé aux membres du projet');
      throw new NotFoundException('Projet introuvable');
    }
    return project;
  }

  /** WRITE resolver — membership AND « Écriture », enforced here so a new caller is safe by default. */
  private async resolveWritableProject(accountId: string, slug: string) {
    const project = await this.resolveMemberProject(accountId, slug);
    assertCanWrite(project as never, accountId);
    return project;
  }
}

/** `base` if free, else `base-2`, `base-3`, … — unique across BOTH Work.slug and Project.slug (CS-1 create,
 *  CS-12 duplicate). */
export async function uniqueProjectAndWorkSlug(prisma: Pick<PrismaService, 'work' | 'project'>, base: string): Promise<string> {
  const [works, projects] = await Promise.all([
    prisma.work.findMany({ where: { slug: { startsWith: base } }, select: { slug: true } }),
    prisma.project.findMany({ where: { slug: { startsWith: base } }, select: { slug: true } }),
  ]);
  const taken = new Set<string>([...works.map((w) => w.slug), ...projects.map((p) => p.slug).filter((s): s is string => !!s)]);
  if (!taken.has(base)) return base;
  let i = 2;
  while (taken.has(`${base}-${i}`)) i++;
  return `${base}-${i}`;
}

function firstRole(roles: string[] | undefined | null): CreatorRole | null {
  return (roles?.[0] as CreatorRole | undefined) ?? null;
}

/** Resolve an owned, ready cover media (kind 'cover') → its public URL. Bad kind/status → 400.
 *  Shared by the project cover (CS-1/CS-2) and the chapter cover (Studio 5E). */
export async function resolveCoverMedia(media: MediaService, accountId: string, mediaId: string): Promise<string> {
  const m = await media.getForOwner(accountId, mediaId); // enforces ownership (403/404)
  if (m.kind !== 'cover') throw new BadRequestException('Le média doit être une couverture');
  if (m.status !== 'ready') throw new BadRequestException("La couverture n'est pas encore prête");
  const web = (m.variants as { web?: string }).web ?? null;
  if (!web) throw new BadRequestException("La couverture n'est pas encore prête");
  return web;
}

/** CS-2 membership: the project owner OR a WorkCreator on the linked Work. Shared by the workspace
 *  read, the info PATCH, and the page routes (PagesService) — the single membership rule for CS-2. */
export function isMemberOf(
  project: { ownerId: string; deletedAt?: Date | null; work: { creators: { accountId: string }[] } | null },
  accountId: string,
): boolean {
  // CS-16: a soft-deleted project has no members for any route that reaches it (by slug, page, asset, label…).
  if (project.deletedAt) return false;
  if (project.ownerId === accountId) return true;
  return project.work?.creators.some((c) => c.accountId === accountId) ?? false;
}

function strip(row: MyProjectItem & { _createdAt: number; _workId?: string; _workPublished?: boolean }): MyProjectItem {
  const { _createdAt, _workId, _workPublished, ...item } = row;
  void _createdAt;
  void _workId;
  void _workPublished;
  return item;
}

/** Studio 3A — a row with no production pipeline (collection, illustration): N/N, nothing held. */
function doneRow(count: number, online: boolean): Partial<MyProjectItem> {
  return {
    pageCount: count,
    validatedCount: count,
    heldByMe: 0,
    memberCount: 1,
    currentChapter: null,
    publishedChapter: null,
    readyToPublish: false,
    online,
    archivedAt: null,
    canManage: false, // no archive column on collections / illustrations
    canWrite: true, // always the caller's own
  };
}

/** Summary is derived from the UNFILTERED merged set (story: counts reflect everything you own). */
function deriveSummary(rows: Array<MyProjectItem & { _createdAt: number }>): MyProjectsSummary {
  const now = Date.now();
  let active = 0;
  let enRevision = 0;
  let nextMs: number | null = null;
  for (const r of rows) {
    if (ACTIVE_STATUSES.has(r.status!)) active++;
    if (r.status === 'en révision') enRevision++;
    if (r.nextReleaseAt) {
      const t = new Date(r.nextReleaseAt).getTime();
      if (t > now && (nextMs === null || t < nextMs)) nextMs = t;
    }
  }
  return { active, enRevision, nextReleaseAt: nextMs === null ? null : new Date(nextMs).toISOString() };
}

/**
 * CS-7 — the chapter's chip progress: done ÷ « planches prévues ». The arithmetic itself lives in the
 * shared `chapterProgressPct` (R3-3), which the kanban board also uses when it recomputes locally.
 * `done` = the chapter's linked cards at the terminal PageStage.
 */
function workspaceChapterProgress(
  targetPages: number | null,
  pages: { chapterId: string; stage: string }[],
  chapterId: string,
): number {
  const terminal = PAGE_STAGES[PAGE_STAGES.length - 1];
  const own = pages.filter((p) => p.chapterId === chapterId);
  const done = own.filter((p) => p.stage === terminal).length;
  return chapterProgressPct(done, targetPages ?? own.length); // no target: against the planches that exist
}
