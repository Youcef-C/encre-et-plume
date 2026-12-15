import { ConflictException, BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import type {
  AddAssetVersionRequest,
  AssetHistoryResponse,
  AssetItem,
  AssetKind,
  AssetListQuery,
  AssetListResponse,
  AssetPreviewResponse,
  AssetType,
  AssetUsageResponse,
  AssetVersionItem,
  AssetVersionStatus,
  CreateAssetFromUrlRequest,
  CreateAssetRequest,
  LinkAssetRequest,
  PlancheArt,
} from '@encre-et-plume/shared';
import type { Prisma } from '@prisma/client';
import {
  ASSET_ALLOWED_CONTENT_TYPES,
  ASSET_KIND_META,
  ASSET_KINDS,
  ASSET_SORTS,
  ASSET_TYPES,
  ASSETS_PAGE_SIZE,
  DRAWING_SOURCE_CONTENT_TYPES,
  DRAWING_SOURCE_EXTENSIONS,
  MAX_UPLOAD_BYTES,
  MULTI_LINK_ASSET_TYPES,
  PAGE_FILE_TAGS,
  PSD_CONTENT_TYPE,
  PLANCHE_FORMATS,
  PROJECT_STORAGE_QUOTA_BYTES,
  isPlancheFormat,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { fetchPublic } from './public-fetch';
import { MediaService, sanitizeDocxHtml } from '../media/media.service';
import { S3StorageService } from '../media/s3-storage.service';
import { CorrectionsService } from './corrections.service';
import { NotificationsService } from '../notifications/notifications.service';
import { OPEN_CORRECTION_STATUS } from './open-corrections';
import { isMemberOf } from './projects.service';
import { GROUP_GATE_CREATORS, assertCanMerge, assertCanWrite, canManageProject, hasGroupPermission, lockGroup, type ProjectWithCreators } from './members.service';

const SIGNED_URL_TTL = () => Number(process.env['MEDIA_SIGNED_URL_TTL'] ?? 300);
const TEXT_PREVIEW_CAP = 500 * 1024; // 500 KB — small derived text payload
const FETCH_TIMEOUT_MS = 15_000; // « Depuis un lien »: the whole fetch (every hop) has this budget

const ASSET_ALLOWED_SET = new Set<string>(ASSET_ALLOWED_CONTENT_TYPES);
const DRAWING_EXT_SET = new Set<string>(DRAWING_SOURCE_EXTENSIONS);
const DRAWING_CT_SET = new Set<string>(DRAWING_SOURCE_CONTENT_TYPES);
const ASSET_TYPE_SET = new Set<string>(ASSET_TYPES);
const ASSET_SORT_SET = new Set<string>(ASSET_SORTS);
const PAGE_TAG_SET = new Set<string>(PAGE_FILE_TAGS);
const MULTI_LINK_SET = new Set<string>(MULTI_LINK_ASSET_TYPES); // scenario/texte/ref → many cards
const ASSET_KIND_SET = new Set<string>(ASSET_KINDS);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Include feeding AssetItem.linkedPages — every linked card in link order (createdAt asc). */
const ASSET_PAGE_LINKS_INCLUDE = {
  pageLinks: { include: { page: { select: { id: true, title: true } } }, orderBy: { createdAt: 'asc' } },
} as const;

/** Everything `toAssetItem` reads: links + Studio 5A « N NOTES » (open corrections) + « FIGÉ » (CS-20 pins)
 *  + CS-19 proposals waiting for a « Fusion » holder (versions, and Q3 planche links). */
const ASSET_ITEM_INCLUDE = {
  ...ASSET_PAGE_LINKS_INCLUDE,
  linkProposals: {
    select: { pageId: true, proposedById: true, createdAt: true, page: { select: { title: true } }, proposedBy: { select: { displayName: true } } },
    orderBy: { createdAt: 'asc' as const },
  },
  corrections: { where: OPEN_CORRECTION_STATUS, select: { filedAgainstVersion: true } },
  handoffPinnedPages: { select: { drawnAgainstVersion: true }, distinct: ['drawnAgainstVersion' as const] },
  _count: { select: { versions: { where: { status: 'proposee' as const } } } },
};

/** Studio 5A — a chapter's files: its own (chapter kinds), its planches' (via the link join), and the
 *  project-wide ones (no chapter, no planche — ressources and pre-rework unscoped files). */
const chapterScope = (chapterId: string) => ({
  OR: [
    { chapterId },
    { pageLinks: { some: { page: { chapterId } } } },
    // CS-19 Q3: a file only PROPOSED for one of its planches shows there, not in every chapter.
    { linkProposals: { some: { page: { chapterId } } } },
    { chapterId: null, pageLinks: { none: {} }, linkProposals: { none: {} } },
  ],
});

/** « Format imposé » for planche kinds — enforced only where the media pipeline read the pixels
 *  (raster images); PSD / TIFF / PDF carry no dimensions, so they pass. */
function assertPlancheFormat(kind: string | null | undefined, media: MediaRow): void {
  if (!kind || ASSET_KIND_META[kind as AssetKind]?.scope !== 'planche') return;
  if (!media.width || !media.height || isPlancheFormat(media.width, media.height)) return;
  const { single, double } = PLANCHE_FORMATS;
  throw new BadRequestException(
    `Format refusé : une planche fait ${single.width} × ${single.height} px (simple) ou ${double.width} × ${double.height} px (double).`,
  );
}

type MediaRow = {
  id: string;
  ownerId: string;
  kind: string;
  status: string;
  contentType: string;
  size: number;
  bucketKey: string;
  visibility: string;
  variants: Record<string, string>;
  width?: number | null;
  height?: number | null;
};

/** D1: image (incl. .psd) or a drawing-source extension (.clip/.kra/.procreate/… — CS-3 2026-07-13) →
 *  dessin; a text/docx/pdf whose filename matches "scénario" → scenario, else texte. */
function deriveAssetType(contentType: string, filename: string): AssetType {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  if (DRAWING_EXT_SET.has(ext)) return 'dessin';
  if (contentType.startsWith('image/')) return 'dessin';
  return /sc[eé]nario/i.test(filename) ? 'scenario' : 'texte';
}

/**
 * CS-3 project assets — versioned logical files backed by F-10 Media. Every route is member-gated
 * (owner or WorkCreator via isMemberOf, mirroring CS-2): unknown → 404, non-member public → 403,
 * non-member private → 404 (no existence leak). Bytes never flow through here — MediaService owns
 * storage; this service registers/versions/links/lists and resolves display URLs server-side.
 */
@Injectable()
export class AssetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly s3: S3StorageService,
    // CS-5: optional so the direct-construction specs (new AssetsService(prisma, media, s3)) still work;
    // Nest injects it in production. No import cycle — CorrectionsService never imports AssetsService.
    @Optional() private readonly corrections?: CorrectionsService,
    // Studio 5A « Prévenir le groupe » — optional for the same direct-construction reason.
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  // ── B2: register (or D10 re-import → append version) ──────────────────────
  async createAsset(accountId: string, slug: string, body: CreateAssetRequest): Promise<AssetItem> {
    const project = await this.resolveWritableProject(accountId, slug);
    const filename = (body.filename ?? '').trim();
    if (!filename) throw new BadRequestException('Nom de fichier requis');
    if (filename.length > 255) throw new BadRequestException('Nom de fichier trop long');

    const { kind, chapterId, pageId } = await this.resolveDestination(project, body);

    const media = await this.loadOwnReadyAssetMedia(accountId, body.mediaId);
    assertPlancheFormat(kind, media);

    const existing = await this.prisma.asset.findUnique({
      where: { projectId_filename: { projectId: project.id, filename } },
    });
    if (existing) return this.appendVersion(accountId, project, existing, media, body.note, body.notifyGroup);

    // B7: a declared type overrides derivation; Studio 5A: the kind decides the type.
    const type = body.type ?? (kind ? ASSET_KIND_META[kind].type : deriveAssetType(media.contentType, filename));
    const created = await this.prisma.$transaction(async (tx) => {
      const asset = await tx.asset.create({
        data: { projectId: project.id, type: type as never, kind, chapterId, filename, currentVersion: 1, lastVersion: 1, size: media.size, mediaId: media.id },
      });
      await tx.assetVersion.create({
        data: { assetId: (asset as { id: string }).id, version: 1, mediaId: media.id, size: media.size, note: body.note ?? null, authorId: accountId },
      });
      return asset as { id: string };
    });
    // The planche link reuses the CS-3 link path (linkedFileIds + file-tag chips stay in step). Without « Fusion »
    // it is only PROPOSED (CS-19 Q3), and the proposal's notice is the one « Prévenir le groupe » sends.
    const proposing = !!pageId && !hasGroupPermission(project, accountId, 'fusion');
    const item = pageId ? await this.linkToPage(accountId, created.id, { pageId }, { notifyGroup: !!body.notifyGroup }) : await this.getAssetItem(created.id);
    if (body.notifyGroup && !proposing) await this.notifyGroup(project, accountId, `Nouveau fichier : ${filename}`);
    return item;
  }

  /** Studio 5A — the kind names the destination: a planche kind needs one of THIS project's planches,
   *  a chapter kind one of its chapters, a project kind neither. Checked before any write. */
  private async resolveDestination(
    { id: projectId, workId }: { id: string; workId: string },
    body: Pick<CreateAssetRequest, 'kind' | 'chapterId' | 'pageId'>,
  ): Promise<{ kind: AssetKind | null; chapterId: string | null; pageId: string | null }> {
    const kind = body.kind ?? null;
    if (kind && !ASSET_KIND_SET.has(kind)) throw new BadRequestException('Type de fichier invalide');
    const scope = kind ? ASSET_KIND_META[kind].scope : null;
    const pageId = scope === 'planche' || (!kind && body.pageId) ? (body.pageId ?? null) : null;
    const chapterId = scope === 'chapitre' || (!kind && body.chapterId) ? (body.chapterId ?? null) : null;
    if (scope === 'planche' && !pageId) throw new BadRequestException('Choisissez une planche');
    if (scope === 'chapitre' && !chapterId) throw new BadRequestException('Choisissez un chapitre');
    if (pageId) {
      const page = UUID_RE.test(pageId) ? await this.prisma.page.findFirst({ where: { id: pageId, projectId }, select: { id: true } }) : null;
      if (!page) throw new BadRequestException('Planche invalide');
    }
    if (chapterId) {
      const chapter = UUID_RE.test(chapterId)
        ? await this.prisma.chapter.findFirst({ where: { id: chapterId, workId }, select: { id: true } }) // chapters hang off the work
        : null;
      if (!chapter) throw new BadRequestException('Chapitre invalide');
    }
    return { kind, chapterId, pageId };
  }

  /** « Prévenir le groupe » — every other member (or only those `only` keeps) gets a project_activity
   *  notification. Never throws.
   *  ponytail: inline like CS-5's notifyMembers; move to the F-8 queue if groups grow large. */
  private async notifyGroup(
    project: ProjectWithCreators & { id: string },
    actorId: string,
    message: string,
    only: (accountId: string) => boolean = () => true,
  ): Promise<void> {
    const recipients = new Set([project.ownerId, ...(project.work?.creators.map((c) => c.accountId) ?? [])].filter(only));
    recipients.delete(actorId);
    for (const recipientId of recipients) await this.notifyOne(recipientId, actorId, project.id, message);
  }

  private async notifyOne(recipientId: string, actorId: string, projectId: string, message: string): Promise<void> {
    await this.notifications?.create({ recipientId, type: 'project_activity', refId: projectId, sourceUserId: actorId, message }).catch(() => null);
  }

  // ── B3: import from a URL (SSRF-guarded server-side fetch) ────────────────
  async createFromUrl(accountId: string, slug: string, body: CreateAssetFromUrlRequest): Promise<AssetItem> {
    // Gate BEFORE fetching — never fetch on behalf of a non-member, and never burn a server-side fetch
    // + S3 ingest for a caller `createAsset` is going to refuse anyway (CS-10 B-4 follow-up N1). The
    // Studio 5A destination is checked here too, for the same reason.
    const project = await this.resolveWritableProject(accountId, slug);
    await this.resolveDestination(project, body);
    // SSRF boundary (public-fetch.ts): blocked literals, connect-time address check, ≤3 hops, one 15 s budget.
    const { buffer, contentType } = await fetchPublic(body.url, {
      maxBytes: MAX_UPLOAD_BYTES,
      accept: (ct) => ASSET_ALLOWED_SET.has(ct),
      timeoutMs: FETCH_TIMEOUT_MS,
    });
    const media = await this.media.ingestAsset(accountId, buffer, contentType);
    const filename = (body.filename ?? lastPathSegment(body.url)).trim() || 'fichier';
    const { kind, chapterId, pageId, notifyGroup } = body;
    return this.createAsset(accountId, slug, { mediaId: media.id, filename, type: body.type, kind, chapterId, pageId, notifyGroup });
  }

  // ── B5: add a new version of an existing asset ────────────────────────────
  async addVersion(accountId: string, slug: string, assetId: string, body: AddAssetVersionRequest): Promise<AssetItem> {
    const project = await this.resolveWritableProject(accountId, slug);
    const asset = (await this.prisma.asset.findFirst({ where: { id: assetId, projectId: project.id } })) as
      | { id: string; currentVersion: number; filename: string; kind?: string | null }
      | null;
    if (!asset) throw new NotFoundException('Fichier introuvable');
    const media = await this.loadOwnReadyAssetMedia(accountId, body.mediaId);
    assertPlancheFormat(asset.kind, media);
    return this.appendVersion(accountId, project, asset, media, body.note, body.notifyGroup);
  }

  /**
   * CS-19 — THE version chokepoint: the upload, the re-import and the CS-4 editor snapshot all land here.
   * A « Fusion » holder's version is integrated and becomes the head (unchanged behaviour); anyone
   * else's is a PROPOSAL: saved and visible, but the head (what the œuvre shows) does not move until a
   * Fusion holder integrates it. Same transaction either way.
   */
  private async appendVersion(
    accountId: string,
    project: ProjectWithCreators & { id: string },
    asset: { id: string; filename: string },
    media: MediaRow,
    note?: string,
    notifyGroup?: boolean,
  ): Promise<AssetItem> {
    const integrate = hasGroupPermission(project, accountId, 'fusion');
    const version = await this.prisma.$transaction(async (tx) => {
      // High-water mark, not currentVersion + 1 nor max(surviving) + 1: deleting versions repoints the head,
      // and a reused number would retarget Correction.filedAgainstVersion / handoff pins (the past is never
      // rewritten). The increment also row-locks the asset, serializing concurrent uploads.
      const { lastVersion } = await tx.asset.update({ where: { id: asset.id }, data: { lastVersion: { increment: 1 } }, select: { lastVersion: true } });
      await tx.assetVersion.create({
        data: { assetId: asset.id, version: lastVersion, mediaId: media.id, size: media.size, note: note ?? null, authorId: accountId, status: integrate ? 'integree' : 'proposee' },
      });
      if (integrate) await this.repointHead(tx, asset.id, { version: lastVersion, mediaId: media.id, size: media.size });
      return lastVersion;
    });
    if (integrate) {
      // CS-5 B5: a new version lands → notify authors of this file's open corrections (never throws).
      await this.corrections?.notifyNewVersion(asset.id, accountId);
      if (notifyGroup) await this.notifyGroup(project, accountId, `Nouvelle version de ${asset.filename}`);
      return this.getAssetItem(asset.id);
    }
    // Whoever can integrate it has to learn it exists; « Prévenir le groupe » widens that to every member.
    await this.notifyGroup(
      project,
      accountId,
      `Nouvelle version proposée de ${asset.filename}, en attente de fusion`,
      notifyGroup ? undefined : (id) => hasGroupPermission(project, id, 'fusion'),
    );
    return { ...(await this.getAssetItem(asset.id)), proposedVersion: version };
  }

  /** The head repoint (CS-3 active version, new integrated version, CS-18 delete; CS-19 integrate uses its
   *  forward-only form): currentVersion drives linkedFiles[].version, the "⎘ vN" badge, the preview
   *  (getPreview signs asset.mediaId), the grid. */
  private async repointHead(db: Prisma.TransactionClient, assetId: string, to: { version: number; mediaId: string; size: number }): Promise<void> {
    await db.asset.update({ where: { id: assetId }, data: { currentVersion: to.version, mediaId: to.mediaId, size: to.size } });
  }

  // ── set the active/current version (repoints the Asset head; does NOT create a version) ──
  async setActiveVersion(accountId: string, assetId: string, version: number): Promise<AssetItem> {
    const asset = await this.loadMemberAsset(accountId, assetId);
    // CS-19: repointing the head IS a merge, so « Fusion » (was « Écriture ») — a deliberate tightening.
    assertCanMerge(asset.project, accountId);
    if (!Number.isInteger(version) || version < 1) throw new BadRequestException('Version invalide');
    if (version === asset.currentVersion) return this.getAssetItem(assetId); // idempotent no-op
    const target = (await this.prisma.assetVersion.findUnique({
      where: { assetId_version: { assetId, version } },
    })) as { mediaId: string; size: number; status?: string } | null;
    if (!target) throw new NotFoundException('Version introuvable');
    if (target.status === 'proposee') throw new ConflictException('Cette version attend sa fusion : intégrez-la ou rejetez-la.');
    await this.repointHead(this.prisma, assetId, { version, mediaId: target.mediaId, size: target.size });
    return this.getAssetItem(assetId);
  }

  // ── CS-19: integrate a proposed version (« Fusion »): it becomes integree AND the head ──
  async integrateVersion(accountId: string, assetId: string, version: number): Promise<AssetItem> {
    const asset = await this.loadMemberAsset(accountId, assetId);
    assertCanMerge(asset.project, accountId); // a proposer never integrates their own without the right
    const row = await this.loadVersionRow(assetId, version);
    if (row.status === 'integree') return this.getAssetItem(assetId); // idempotent no-op
    const integrated = await this.prisma.$transaction(async (tx) => {
      await this.lockAndAssertMerge(tx, asset, accountId);
      // Conditional: of two concurrent integrations (or an integrate racing a reject) exactly one writes.
      const { count } = await tx.assetVersion.updateMany({ where: { assetId, version, status: 'proposee' }, data: { status: 'integree' } });
      if (count === 0) return false;
      // The forward-only form of repointHead: integrating an older proposal over a newer integrated head
      // would silently roll the œuvre back. The WHERE is re-checked under the row lock, so it holds under races.
      const { count: forward } = await tx.asset.updateMany({
        where: { id: assetId, currentVersion: { lt: version } },
        data: { currentVersion: version, mediaId: row.mediaId, size: row.size },
      });
      if (forward === 0) throw new ConflictException('Une version plus récente est déjà intégrée.');
      return true;
    });
    if (integrated) {
      await this.corrections?.notifyNewVersion(assetId, accountId);
      if (row.authorId !== accountId) await this.notifyOne(row.authorId, accountId, asset.projectId, `Votre version ${version} de ${asset.filename} a été intégrée`);
    }
    return this.getAssetItem(assetId);
  }

  // ── CS-19: reject a proposed version (« Fusion », or its author withdrawing it): row + blob go ──
  async rejectVersion(accountId: string, assetId: string, version: number): Promise<AssetItem> {
    const asset = await this.loadMemberAsset(accountId, assetId);
    const row = await this.loadVersionRow(assetId, version);
    if (row.authorId !== accountId && !hasGroupPermission(asset.project, accountId, 'fusion')) {
      throw new ForbiddenException("Vous n'avez pas la permission « Fusion » sur ce projet.");
    }
    // An integrated version is history: CS-18's delete is that path, so neither becomes a backdoor for the other.
    if (row.status === 'integree') throw new ConflictException('Cette version est déjà intégrée : supprimez-la depuis l’historique.');
    const blobStillUsed = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.assetVersion.deleteMany({ where: { assetId, version, status: 'proposee' } });
      if (count === 0) throw new ConflictException('Cette version vient d’être intégrée ou retirée.');
      return (await tx.assetVersion.count({ where: { assetId, mediaId: row.mediaId } })) > 0;
    });
    if (!blobStillUsed) await this.media.deleteMediaById(row.mediaId).catch(() => {}); // best effort, like deleteVersion
    if (row.authorId !== accountId) await this.notifyOne(row.authorId, accountId, asset.projectId, `Votre version ${version} de ${asset.filename} a été rejetée`);
    return this.getAssetItem(assetId);
  }

  /**
   * CS-19 — the « Fusion » gate again, inside the integration's transaction: take the group lock (the order every
   * group writer takes, so a permission change in flight commits first), then re-read the caller's right. One revoked
   * while the request waited is refused with the same 403 as if it had never been held.
   */
  private async lockAndAssertMerge(tx: Prisma.TransactionClient, asset: { projectId: string; project: ProjectWithCreators }, accountId: string): Promise<void> {
    await lockGroup(tx, asset.projectId, (asset.project as ProjectWithCreators & { workId: string }).workId);
    const gate = await tx.project.findUnique({ where: { id: asset.projectId }, select: { ownerId: true, work: { select: { creators: GROUP_GATE_CREATORS } } } });
    if (!gate) throw new NotFoundException('Fichier introuvable');
    assertCanMerge(gate, accountId);
  }

  private async loadVersionRow(assetId: string, version: number) {
    const row = (await this.prisma.assetVersion.findUnique({ where: { assetId_version: { assetId, version } } })) as
      | { status: 'proposee' | 'integree'; authorId: string; mediaId: string; size: number }
      | null;
    if (!row) throw new NotFoundException('Version introuvable');
    return row;
  }

  // ── B6: version chain ─────────────────────────────────────────────────────
  async getVersions(accountId: string, assetId: string): Promise<AssetVersionItem[]> {
    const asset = await this.loadMemberAsset(accountId, assetId);
    const rows = await this.prisma.assetVersion.findMany({
      where: { assetId },
      orderBy: { version: 'desc' },
      include: { author: { select: { displayName: true } } },
    });
    const mediaRows = await this.prisma.media.findMany({
      where: { id: { in: [...new Set(rows.map((r) => (r as { mediaId: string }).mediaId))] } },
    });
    const mediaById = new Map(mediaRows.map((m) => [(m as unknown as MediaRow).id, m as unknown as MediaRow]));
    return Promise.all(
      rows.map(async (r) => {
        const row = r as unknown as {
          version: number; mediaId: string; size: number; note: string | null; status: AssetVersionStatus;
          authorId: string; createdAt: Date; author: { displayName: string };
        };
        return {
          version: row.version,
          mediaId: row.mediaId,
          size: row.size,
          note: row.note,
          authorId: row.authorId,
          authorName: row.author.displayName,
          createdAt: row.createdAt.toISOString(),
          thumbnailUrl: await this.resolveThumb(mediaById.get(row.mediaId)),
          active: row.version === asset.currentVersion,
          status: row.status,
        };
      }),
    );
  }

  // ── CS-18: delete ONE version (author or project leader); the chain stays linear and never empty ──
  async deleteVersion(accountId: string, assetId: string, version: number): Promise<AssetItem> {
    const asset = await this.loadMemberAsset(accountId, assetId); // soft-deleted projects 404 here
    const row = await this.prisma.assetVersion.findUnique({ where: { assetId_version: { assetId, version } } });
    if (!row) throw new NotFoundException('Version introuvable');
    if (row.authorId !== accountId && !canManageProject(asset.project as never, accountId)) {
      throw new ForbiddenException('Seuls l’auteur de la version et les responsables du projet peuvent la supprimer.');
    }
    // CS-19: a proposal is withdrawn through reject (row + blob); this path is for integrated history only.
    if (row.status === 'proposee') throw new ConflictException('Cette version attend sa fusion : rejetez-la plutôt.');
    // Deleting the active version MOVES the head, which is a merge: « Fusion » (leadership implies it).
    if (version === asset.currentVersion) assertCanMerge(asset.project, accountId);
    const blobStillUsed = await this.prisma.$transaction(async (tx) => {
      // A correction still open against this number would silently point at nothing: refuse, the past stays readable.
      if ((await tx.correction.count({ where: { assetId, filedAgainstVersion: version, ...OPEN_CORRECTION_STATUS } })) > 0) {
        throw new ConflictException('Des corrections ouvertes portent sur cette version : elle ne peut pas être supprimée.');
      }
      // 5F — same rule as a whole-file delete, inside the transaction so a publish cannot slip in between.
      const media = await tx.media.findMany({ where: { id: row.mediaId }, select: { bucketKey: true, variants: true } });
      const keys = media.flatMap((m) => [m.bucketKey, ...Object.values((m.variants ?? {}) as Record<string, string>)]).filter(Boolean);
      if (keys.length > 0 && (await tx.planche.count({ where: { image: { in: keys } } })) > 0) {
        throw new ConflictException('Cette version illustre un chapitre publié : elle ne peut pas être supprimée.');
      }
      // CS-19: a file always keeps one INTEGRATED version — proposals alone can never be what the œuvre shows.
      if ((await tx.assetVersion.count({ where: { assetId, status: 'integree' } })) <= 1) throw new ConflictException('Impossible de supprimer la seule version intégrée du fichier.');
      const rest = await tx.assetVersion.findMany({ where: { assetId, version: { not: version } }, orderBy: { version: 'asc' }, select: { version: true, mediaId: true, size: true, status: true } });
      if (version === asset.currentVersion) {
        // CS-3 active-version rule: repoint the head to the nearest remaining INTEGRATED version (older first) BEFORE the row goes.
        const integrated = rest.filter((v) => v.status !== 'proposee');
        const nearest = [...integrated].reverse().find((v) => v.version < version) ?? integrated[0]!;
        await this.repointHead(tx, assetId, nearest);
      }
      await tx.assetVersion.delete({ where: { assetId_version: { assetId, version } } });
      return rest.some((v) => v.mediaId === row.mediaId);
    });
    if (!blobStillUsed) await this.media.deleteMediaById(row.mediaId).catch(() => {}); // best effort, like deleteAsset
    return this.getAssetItem(assetId);
  }

  // ── link asset → card (2026-07-14: scenario/texte/ref = many cards; dessin/page = one; B8 re-type) ──
  // CS-19 Q3 (owner decision 2026-12-15): without « Fusion » the link is only PROPOSED (proposeLink).
  // `opts` is internal (no controller passes it): `direct` is for a card's own FIRST draft, created by the CS-4 editor
  // when the card has none: it replaces nothing, so it links at once whoever writes it.
  async linkToPage(
    accountId: string,
    assetId: string,
    body: LinkAssetRequest,
    opts: { notifyGroup?: boolean; direct?: boolean } = {},
  ): Promise<AssetItem> {
    // CS-10 B-4 follow-up N2: this mutates the asset (`nextType` re-types it) and its page links, so it
    // is a write. Left membership-only, a member without « Écriture » could re-type the scenario asset
    // out of `resolveEditorAsset`'s range and strand the editor into materializing a duplicate.
    const asset = await this.loadWritableAsset(accountId, assetId);
    const page = await this.loadLinkTarget(asset.projectId, body.pageId);
    if (!opts.direct && !hasGroupPermission(asset.project, accountId, 'fusion')) {
      return this.proposeLink(accountId, asset, page, body.type, !!opts.notifyGroup);
    }
    await this.prisma.$transaction((tx) => this.writeLink(tx, assetId, page.id, body.type));
    return this.getAssetItem(assetId);
  }

  private async loadLinkTarget(projectId: string, pageId: string) {
    const page = await this.prisma.page.findUnique({
      where: { id: pageId },
      select: { id: true, projectId: true, title: true }, // the link itself re-reads the card under its lock (writeLink)
    });
    if (!page || page.projectId !== projectId) throw new BadRequestException('Carte invalide');
    return page;
  }

  /** The link write itself (a Fusion holder's link, or an integrated proposal), inside the caller's transaction. */
  private async writeLink(tx: Prisma.TransactionClient, assetId: string, pageId: string, type?: AssetType): Promise<void> {
    // CS-19 Q3: lock the planche, then re-read it and the file's links under the lock, so a link written meanwhile
    // (another integration, a direct link) is kept instead of being overwritten from a stale read. NO KEY UPDATE:
    // the writers of a planche's links queue here, child-row inserts (comments, corrections) do not wait.
    await tx.$queryRaw`SELECT "id" FROM "Page" WHERE "id" = ${pageId}::uuid FOR NO KEY UPDATE`;
    const page = await tx.page.findUnique({ where: { id: pageId }, select: { id: true, linkedFileIds: true, fileTags: true } });
    const asset = await tx.asset.findUnique({ where: { id: assetId }, select: { type: true, pageLinks: { select: { pageId: true } } } });
    if (!page || !asset) throw new NotFoundException('Carte ou fichier introuvable');
    const oldType = asset.type as AssetType;
    const nextType = type ?? oldType; // B8: section-scoped link re-types the asset
    // Cardinality is decided on the POST-re-type type: dessin/page always replace all other links
    // ("re-link replaces"), scenario/texte/ref add (idempotent). D-ML1: no rejection path.
    const isSingleCard = !MULTI_LINK_SET.has(nextType);
    const alreadyLinkedHere = asset.pageLinks.some((l) => l.pageId === page.id);
    const otherPageIds = asset.pageLinks.filter((l) => l.pageId !== page.id).map((l) => l.pageId);
    const keptOtherPageIds = isSingleCard ? [] : otherPageIds;

    // Re-type FIRST, so type-based prune counts already reflect the new type on every touched card.
    if (nextType !== oldType) {
      await tx.asset.update({ where: { id: assetId }, data: { type: nextType } });
    }

    // Single-card types replace: drop every other link, pruning each old card by the OLD type.
    if (isSingleCard) {
      for (const otherId of otherPageIds) {
        await tx.assetPageLink.delete({ where: { assetId_pageId: { assetId, pageId: otherId } } });
        await this.detachFromPage(tx, otherId, assetId, oldType);
      }
    }

    // Add this card's link (idempotent — same-page re-link is a no-op via skipDuplicates).
    await tx.assetPageLink.createMany({ data: [{ assetId, pageId: page.id }], skipDuplicates: true });

    // Target-card fileTags: on same-page re-classification prune the old chip; then add the new chip.
    let fileTags: string[] = page.fileTags;
    if (alreadyLinkedHere && nextType !== oldType && PAGE_TAG_SET.has(oldType) && fileTags.includes(oldType)) {
      // asset.type is now nextType → this count only sees OTHER linked assets of the old type.
      const stillJustified = await tx.asset.count({ where: { id: { in: page.linkedFileIds }, type: oldType } });
      if (stillJustified === 0) fileTags = fileTags.filter((t) => t !== oldType);
    }
    if (PAGE_TAG_SET.has(nextType) && !fileTags.includes(nextType)) {
      fileTags = [...fileTags, nextType];
    }

    const linkedFileIds = page.linkedFileIds.includes(assetId) ? page.linkedFileIds : [...page.linkedFileIds, assetId];
    const data: Record<string, unknown> = { linkedFileIds };
    if (fileTags !== page.fileTags) data.fileTags = fileTags;
    await tx.page.update({ where: { id: page.id }, data });

    // Re-type ripple (A6): the asset's stored type changed for EVERY card it stays linked to, so
    // reconcile chips on the OTHER still-linked cards (shared types keep them).
    if (nextType !== oldType) {
      for (const otherId of keptOtherPageIds) {
        await this.reconcileRetypeTags(tx, otherId, assetId, oldType, nextType);
      }
    }
    // A direct link settles a pending proposal for the same card (CS-19 Q3).
    await tx.assetLinkProposal.deleteMany({ where: { assetId, pageId: page.id } });
  }

  /**
   * CS-19 Q3 (owner decision 2026-12-15, Option A): a member without « Fusion » attaching a file to a card (« ＋ Importer »
   * for a planche, or any link / re-link) does not change what the card uses. The link waits in AssetLinkProposal for a
   * Fusion holder's « Intégrer » or « Rejeter », like a proposed version. Re-linking a file to a card it is already on,
   * with the same type, changes nothing and proposes nothing.
   */
  private async proposeLink(
    accountId: string,
    asset: { id: string; type: AssetType; filename: string; projectId: string; pageLinks: { pageId: string }[]; project: ProjectWithCreators },
    page: { id: string; title: string },
    type: AssetType | undefined,
    notifyGroup: boolean,
  ): Promise<AssetItem> {
    if (asset.pageLinks.some((l) => l.pageId === page.id) && (type ?? asset.type) === asset.type) return this.getAssetItem(asset.id);
    // The same proposal again (file, card, type): nothing new to tell anyone.
    const pending = await this.prisma.assetLinkProposal.findUnique({ where: { assetId_pageId: { assetId: asset.id, pageId: page.id } }, select: { type: true } });
    if (pending && pending.type === (type ?? null)) return this.getAssetItem(asset.id);
    await this.prisma.assetLinkProposal.upsert({
      where: { assetId_pageId: { assetId: asset.id, pageId: page.id } },
      create: { assetId: asset.id, pageId: page.id, type: (type ?? null) as never, proposedById: accountId },
      update: { type: (type ?? null) as never },
    });
    // Whoever can integrate it has to learn it exists; « Prévenir le groupe » widens that to every member.
    await this.notifyGroup(
      { ...asset.project, id: asset.projectId },
      accountId,
      `Fichier proposé pour « ${page.title} » : ${asset.filename}, en attente de fusion`,
      notifyGroup ? undefined : (id) => hasGroupPermission(asset.project, id, 'fusion'),
    );
    return this.getAssetItem(asset.id);
  }

  // ── CS-19 Q3: integrate a proposed link (« Fusion »): it becomes a real link ──
  async integrateLink(accountId: string, assetId: string, pageId: string): Promise<AssetItem> {
    const asset = await this.loadMemberAsset(accountId, assetId);
    assertCanMerge(asset.project, accountId); // a proposer never integrates their own without the right
    const proposal = await this.prisma.assetLinkProposal.findUnique({ where: { assetId_pageId: { assetId, pageId } } });
    if (!proposal) {
      if (asset.pageLinks.some((l) => l.pageId === pageId)) return this.getAssetItem(assetId); // integrated meanwhile: no-op
      throw new NotFoundException('Proposition introuvable');
    }
    const page = await this.loadLinkTarget(asset.projectId, pageId);
    const integrated = await this.prisma.$transaction(async (tx) => {
      await this.lockAndAssertMerge(tx, asset, accountId);
      // Claim: of two concurrent integrations (or an integrate racing a reject) exactly one writes.
      const { count } = await tx.assetLinkProposal.deleteMany({ where: { id: proposal.id } });
      if (count === 0) return false;
      await this.writeLink(tx, assetId, pageId, (proposal.type ?? undefined) as AssetType | undefined);
      return true;
    });
    if (integrated && proposal.proposedById !== accountId) {
      await this.notifyOne(proposal.proposedById, accountId, asset.projectId, `${asset.filename} est maintenant lié à « ${page.title} »`);
    }
    return this.getAssetItem(assetId);
  }

  // ── CS-19 Q3: reject a proposed link (« Fusion », or its author withdrawing it). The file stays in Fichiers. ──
  async rejectLink(accountId: string, assetId: string, pageId: string): Promise<AssetItem> {
    const asset = await this.loadMemberAsset(accountId, assetId);
    const proposal = await this.prisma.assetLinkProposal.findUnique({
      where: { assetId_pageId: { assetId, pageId } },
      include: { page: { select: { title: true } } },
    });
    if (!proposal) throw new NotFoundException('Proposition introuvable');
    if (proposal.proposedById !== accountId && !hasGroupPermission(asset.project, accountId, 'fusion')) {
      throw new ForbiddenException("Vous n'avez pas la permission « Fusion » sur ce projet.");
    }
    const { count } = await this.prisma.assetLinkProposal.deleteMany({ where: { id: proposal.id } });
    if (count === 0) throw new ConflictException('Cette proposition vient d’être intégrée ou retirée.');
    if (proposal.proposedById !== accountId) {
      await this.notifyOne(proposal.proposedById, accountId, asset.projectId, `${asset.filename} n’a pas été lié à « ${proposal.page.title} »`);
    }
    return this.getAssetItem(assetId);
  }

  // ── per-card unlink (2026-07-14: removes just this card's link; idempotent) ──
  async unlinkFromPage(accountId: string, assetId: string, pageId: string): Promise<AssetItem> {
    if (!pageId) throw new BadRequestException('pageId requis');
    // D-2 sweep: unlinking mutates the link set AND the card's linkedFileIds/fileTags → a write.
    const asset = await this.loadWritableAsset(accountId, assetId);
    if (!asset.pageLinks.some((l) => l.pageId === pageId)) return this.getAssetItem(assetId); // idempotent no-op
    // CS-19 Q3 (fix round 1 ruling): taking a file off a planche changes what it uses, like linking one.
    assertCanMerge(asset.project, accountId, 'Retirer un fichier d’une planche demande le droit « Fusion ».');
    await this.prisma.$transaction(async (tx) => {
      await tx.assetPageLink.delete({ where: { assetId_pageId: { assetId, pageId } } });
      await this.detachFromPage(tx, pageId, assetId, asset.type);
    });
    return this.getAssetItem(assetId);
  }

  // ── delete an asset + ALL its links + its version chain + F-10 blobs ───────
  async deleteAsset(accountId: string, assetId: string): Promise<void> {
    // Deletion is permanent and cascades every version + blob, so it is gated at least as hard as a
    // write. « Écriture » (not leadership) keeps it consistent with the other three routes; if the
    // product later wants destroy to be leader-only, tighten here — `canManageProject` is the seam
    // (NOT `isGroupLeader`, which excludes co-leaders — see the D-1 card-delete rule).
    const asset = await this.loadWritableAsset(accountId, assetId);
    // CS-19 Q3 (fix round 1 ruling): a file a planche uses is taken off it by deleting it too.
    if (asset.pageLinks.length > 0) assertCanMerge(asset.project, accountId, 'Supprimer un fichier lié à une planche demande le droit « Fusion ».');
    const versions = await this.prisma.assetVersion.findMany({ where: { assetId }, select: { mediaId: true } });
    const mediaIds = [...new Set(versions.map((v) => (v as { mediaId: string }).mediaId))];
    // 5F — a published reader planche stores the file's storage key (original or a variant). Deleting
    // the file would blank that page for readers, so refuse while any reader page still shows it.
    const medias = (await this.prisma.media.findMany({
      where: { id: { in: mediaIds } },
      select: { id: true, bucketKey: true, variants: true },
    })) as unknown as { bucketKey: string; variants: Record<string, string> | null }[];
    const keys = medias.flatMap((m) => [m.bucketKey, ...Object.values(m.variants ?? {})]).filter(Boolean);
    if (keys.length > 0 && (await this.prisma.planche.count({ where: { image: { in: keys } } })) > 0) {
      throw new ConflictException('Ce fichier illustre un chapitre publié : il ne peut pas être supprimé.');
    }
    await this.prisma.$transaction(async (tx) => {
      // A7: detach every linked card (linkedFileIds + chip prune) before the row cascades.
      for (const { pageId } of asset.pageLinks) await this.detachFromPage(tx, pageId, assetId, asset.type);
      await tx.asset.delete({ where: { id: assetId } }); // AssetVersion + AssetPageLink cascade (onDelete: Cascade)
    });
    // D-J: best-effort immediate blob cleanup — never fail the request on an S3/Media hiccup.
    for (const id of mediaIds) await this.media.deleteMediaById(id).catch(() => {});
  }

  /** Detach `assetId` from `pageId`: drop it from linkedFileIds and prune the `oldType` file-tag chip
   *  iff no remaining linked asset still justifies it. Shared by link-replace / unlink / delete. */
  private async detachFromPage(tx: Prisma.TransactionClient, pageId: string, assetId: string, oldType: AssetType): Promise<void> {
    const old = await tx.page.findUnique({ where: { id: pageId }, select: { linkedFileIds: true, fileTags: true } });
    if (!old) return;
    const remaining = (old.linkedFileIds as string[]).filter((x) => x !== assetId);
    const data: Record<string, unknown> = { linkedFileIds: remaining };
    if (PAGE_TAG_SET.has(oldType) && (old.fileTags as string[]).includes(oldType)) {
      const stillJustified = await tx.asset.count({ where: { id: { in: remaining }, type: oldType } });
      if (stillJustified === 0) data.fileTags = (old.fileTags as string[]).filter((t) => t !== oldType);
    }
    await tx.page.update({ where: { id: pageId }, data });
  }

  /** Re-type ripple helper: the asset STAYS linked to `pageId` but its type changed old→next. Prune
   *  the old chip iff no remaining linked asset of the old type justifies it, add the new chip. Only
   *  writes when a chip actually changes. */
  private async reconcileRetypeTags(tx: Prisma.TransactionClient, pageId: string, assetId: string, oldType: AssetType, nextType: AssetType): Promise<void> {
    const p = await tx.page.findUnique({ where: { id: pageId }, select: { linkedFileIds: true, fileTags: true } });
    if (!p) return;
    let fileTags = p.fileTags as string[];
    if (PAGE_TAG_SET.has(oldType) && fileTags.includes(oldType)) {
      // asset.type is already nextType in this tx → count sees only OTHER old-type assets.
      const stillJustified = await tx.asset.count({ where: { id: { in: p.linkedFileIds as string[] }, type: oldType } });
      if (stillJustified === 0) fileTags = fileTags.filter((t) => t !== oldType);
    }
    if (PAGE_TAG_SET.has(nextType) && !fileTags.includes(nextType)) fileTags = [...fileTags, nextType];
    if (fileTags !== (p.fileTags as string[])) await tx.page.update({ where: { id: pageId }, data: { fileTags } });
  }

  // ── B4: paginated, filterable list ────────────────────────────────────────
  async list(accountId: string, slug: string, query: AssetListQuery): Promise<AssetListResponse> {
    const project = await this.resolveMemberProject(accountId, slug);

    if (query.type && !ASSET_TYPE_SET.has(query.type)) throw new BadRequestException('Type invalide');
    if (query.sort && !ASSET_SORT_SET.has(query.sort)) throw new BadRequestException('Tri invalide');

    const where: Record<string, unknown> = this.scopeWhere(project.id, query);
    if (query.type) where.type = query.type;
    if (query.pageId) where.pageLinks = { some: { pageId: query.pageId } }; // via the join (@@index([pageId]))
    if (query.q) where.filename = { contains: query.q, mode: 'insensitive' };

    const orderBy =
      query.sort === 'name' ? { filename: 'asc' as const } : query.sort === 'size' ? { size: 'desc' as const } : { updatedAt: 'desc' as const };

    const page = Math.max(1, query.page ?? 1);
    const total = await this.prisma.asset.count({ where });
    const rows = await this.prisma.asset.findMany({
      where,
      orderBy,
      skip: (page - 1) * ASSETS_PAGE_SIZE,
      take: ASSETS_PAGE_SIZE,
      include: ASSET_ITEM_INCLUDE,
    });

    const mediaRows = await this.prisma.media.findMany({
      where: { id: { in: [...new Set(rows.map((r) => (r as { mediaId: string }).mediaId))] } },
    });
    const mediaById = new Map(mediaRows.map((m) => [(m as unknown as MediaRow).id, m as unknown as MediaRow]));
    // « Déposé par » — the CURRENT version's author, one batched read for the whole page.
    const heads = rows.length
      ? ((await this.prisma.assetVersion.findMany({
          where: { OR: rows.map((r) => ({ assetId: (r as { id: string }).id, version: (r as { currentVersion: number }).currentVersion })) },
          select: { assetId: true, author: { select: { displayName: true } } },
        })) as unknown as { assetId: string; author: { displayName: string } }[])
      : [];
    const uploader = new Map(heads.map((h) => [h.assetId, h.author.displayName]));

    const items = await Promise.all(
      rows.map(async (r) => ({
        ...(await this.toAssetItem(r as never, mediaById.get((r as { mediaId: string }).mediaId))),
        uploadedBy: uploader.get((r as { id: string }).id) ?? null,
      })),
    );
    return { items, total, page, pageSize: ASSETS_PAGE_SIZE, totalPages: Math.max(1, Math.ceil(total / ASSETS_PAGE_SIZE)) };
  }

  /** The project + Studio 5A chapter/kind part of a list `where`, shared by `list` and `history`. */
  private scopeWhere(projectId: string, query: { chapterId?: string; kind?: AssetKind }): Record<string, unknown> {
    if (query.kind && !ASSET_KIND_SET.has(query.kind)) throw new BadRequestException('Type de fichier invalide');
    if (query.chapterId && !UUID_RE.test(query.chapterId)) throw new BadRequestException('Chapitre invalide');
    return {
      projectId,
      ...(query.kind ? { kind: query.kind } : {}),
      ...(query.chapterId ? chapterScope(query.chapterId) : {}),
    };
  }

  // ── Studio 5A « Versions précédentes »: the non-current versions of the scoped files ──
  async history(
    accountId: string,
    slug: string,
    query: { chapterId?: string; kind?: AssetKind; page?: number },
  ): Promise<AssetHistoryResponse> {
    const project = await this.resolveMemberProject(accountId, slug);
    const page = Math.max(1, query.page ?? 1);
    // ponytail: Prisma cannot compare `version` with the parent's `currentVersion`, so read the scoped
    // heads (id + currentVersion) once and exclude them; a raw JOIN if a chapter ever holds thousands of files.
    const heads = (await this.prisma.asset.findMany({
      where: this.scopeWhere(project.id, query),
      select: { id: true, currentVersion: true },
    })) as { id: string; currentVersion: number }[];
    const empty = { items: [], total: 0, page, pageSize: ASSETS_PAGE_SIZE, totalPages: 1 };
    if (heads.length === 0) return empty;

    const where = {
      assetId: { in: heads.map((h) => h.id) },
      NOT: heads.map((h) => ({ assetId: h.id, version: h.currentVersion })),
      status: 'integree' as const, // CS-19: a pending proposal is not a « previous » version
    };
    const total = await this.prisma.assetVersion.count({ where });
    const rows = (await this.prisma.assetVersion.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * ASSETS_PAGE_SIZE,
      take: ASSETS_PAGE_SIZE,
      include: {
        author: { select: { displayName: true } },
        asset: { select: { filename: true, type: true, kind: true, ...ASSET_PAGE_LINKS_INCLUDE } },
      },
    })) as unknown as {
      assetId: string; version: number; mediaId: string; size: number; createdAt: Date;
      author: { displayName: string };
      asset: { filename: string; type: AssetType; kind: string | null; pageLinks: { page: { id: string; title: string } }[] };
    }[];
    const mediaRows = (await this.prisma.media.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.mediaId))] } },
    })) as unknown as MediaRow[];
    const mediaById = new Map(mediaRows.map((m) => [m.id, m]));
    const items = await Promise.all(
      rows.map(async (r) => ({
        assetId: r.assetId,
        filename: r.asset.filename,
        type: r.asset.type,
        kind: (r.asset.kind ?? null) as AssetKind | null,
        version: r.version,
        mediaId: r.mediaId,
        size: r.size,
        authorName: r.author.displayName,
        createdAt: r.createdAt.toISOString(),
        thumbnailUrl: await this.resolveThumb(mediaById.get(r.mediaId)),
        linkedPages: (r.asset.pageLinks ?? []).map((pl) => pl.page).filter(Boolean),
      })),
    );
    return { items, total, page, pageSize: ASSETS_PAGE_SIZE, totalPages: Math.max(1, Math.ceil(total / ASSETS_PAGE_SIZE)) };
  }

  // ── Studio 5A « Espace du projet »: bytes per kind, ONE aggregate ──
  async usage(accountId: string, slug: string): Promise<AssetUsageResponse> {
    const project = await this.resolveMemberProject(accountId, slug);
    // ponytail: current-version sizes (Asset.size), not every stored version — what the card names.
    const groups = (await this.prisma.asset.groupBy({
      by: ['kind', 'type'],
      where: { projectId: project.id },
      _sum: { size: true },
    })) as unknown as { kind: string | null; type: string; _sum: { size: number | null } }[];
    const byKind: Record<string, number> = {};
    let usedBytes = 0;
    for (const g of groups) {
      const bytes = g._sum.size ?? 0;
      const key = g.kind ?? g.type; // pre-rework files have no kind — keyed by their type
      byKind[key] = (byKind[key] ?? 0) + bytes;
      usedBytes += bytes;
    }
    return { usedBytes, quotaBytes: PROJECT_STORAGE_QUOTA_BYTES, byKind };
  }

  // ── B7: inline preview payload ────────────────────────────────────────────
  async getPreview(accountId: string, assetId: string): Promise<AssetPreviewResponse> {
    const asset = await this.loadMemberAsset(accountId, assetId);
    const media = (await this.prisma.media.findUnique({ where: { id: asset.mediaId } })) as unknown as MediaRow | null;
    const downloadUrl = (await this.media.signedUrl(accountId, asset.mediaId)).url;
    const base = { downloadUrl, filename: asset.filename, version: asset.currentVersion };
    if (!media) return { mode: 'unavailable', ...base };

    const ct = media.contentType;
    if (ct.startsWith('image/') && ct !== PSD_CONTENT_TYPE) {
      return { mode: 'image', url: await this.signVariant(media, 'web'), ...base };
    }
    if (ct === 'application/pdf') {
      return { mode: 'pdf', url: downloadUrl, ...base }; // stored inline-disposition (D6)
    }
    if (ct === 'text/plain') {
      const buf = await this.s3.getObjectBuffer(media.bucketKey);
      if (buf.length > TEXT_PREVIEW_CAP) return { mode: 'unavailable', ...base };
      return { mode: 'text', text: buf.toString('utf8'), ...base };
    }
    // CS-4: in-app scenario HTML — previewed inline but ALWAYS through the docx sanitizer, never raw (D11).
    if (ct === 'text/html') {
      const buf = await this.s3.getObjectBuffer(media.bucketKey);
      if (buf.length > TEXT_PREVIEW_CAP) return { mode: 'unavailable', ...base };
      return { mode: 'html', html: sanitizeDocxHtml(buf.toString('utf8')), ...base };
    }
    // psd + drawing-source formats: proprietary/binary → download-only, no inline viewer (CS-3).
    if (ct === PSD_CONTENT_TYPE || DRAWING_CT_SET.has(ct)) return { mode: 'unavailable', ...base };
    // docx (and any other document): preview HTML derivative or "processing"
    const previewKey = media.variants?.preview;
    if (!previewKey) return { mode: 'processing', ...base };
    const html = (await this.s3.getObjectBuffer(previewKey)).toString('utf8');
    return { mode: 'html', html, ...base };
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  // Public: reused by ScenarioDocumentsService.snapshotVersion's dedupe no-op (return the unchanged head).
  async getAssetItem(assetId: string): Promise<AssetItem> {
    const asset = await this.prisma.asset.findUnique({
      where: { id: assetId },
      include: ASSET_ITEM_INCLUDE,
    });
    const media = (await this.prisma.media.findUnique({ where: { id: (asset as { mediaId: string }).mediaId } })) as unknown as MediaRow | null;
    return this.toAssetItem(asset as never, media ?? undefined);
  }

  private async toAssetItem(
    asset: {
      id: string; type: AssetType; filename: string; currentVersion: number; size: number; updatedAt: Date;
      pageLinks: { page: { id: string; title: string } }[];
      kind?: string | null; chapterId?: string | null;
      corrections?: { filedAgainstVersion: number }[];
      handoffPinnedPages?: { drawnAgainstVersion: number | null }[];
      _count?: { versions: number };
      linkProposals?: { pageId: string; proposedById: string; createdAt: Date; page: { title: string }; proposedBy: { displayName: string } }[];
    },
    media: MediaRow | undefined,
  ): Promise<AssetItem> {
    const ct = media?.contentType ?? '';
    return {
      id: asset.id,
      type: asset.type,
      filename: asset.filename,
      currentVersion: asset.currentVersion,
      size: asset.size,
      thumbnailUrl: await this.resolveThumb(media),
      // Not previewable: psd, drawing-source formats (octet-stream / format-specific), and unknown.
      previewable: ct !== '' && ct !== PSD_CONTENT_TYPE && !DRAWING_CT_SET.has(ct),
      // 2026-07-14: all cards this asset links to, in link order (createdAt asc); [] when unlinked.
      linkedPages: (asset.pageLinks ?? []).map((pl) => pl.page).filter((p): p is { id: string; title: string } => Boolean(p)),
      updatedAt: asset.updatedAt.toISOString(),
      kind: (asset.kind ?? null) as AssetKind | null,
      chapterId: asset.chapterId ?? null,
      // Same against-current rule as the planche tally (CS-26): a note on v2 of a file now at v5 is superseded.
      openNoteCount: (asset.corrections ?? []).filter((c) => c.filedAgainstVersion === asset.currentVersion).length,
      frozen: (asset.handoffPinnedPages ?? []).some((p) => p.drawnAgainstVersion === asset.currentVersion),
      pendingCount: asset._count?.versions ?? 0,
      proposedLinks: (asset.linkProposals ?? []).map((p) => ({
        pageId: p.pageId,
        title: p.page.title,
        authorId: p.proposedById,
        authorName: p.proposedBy.displayName,
        createdAt: p.createdAt.toISOString(),
      })),
    };
  }

  /**
   * CS-7 R6-1b — thumbnail URL per media id, batched: ONE `Media` query, then the same public/signed
   * resolution `resolveThumb` gives the asset list and the preview. The chapter strip calls this
   * instead of growing a second signing path next to it. Unknown / thumb-less media map to `null`.
   */
  async thumbnailUrlsByMediaId(mediaIds: string[]): Promise<Map<string, string | null>> {
    const urls = new Map<string, string | null>();
    const ids = [...new Set(mediaIds)];
    if (ids.length === 0) return urls;
    const rows = (await this.prisma.media.findMany({ where: { id: { in: ids } } })) as unknown as MediaRow[];
    await Promise.all(rows.map(async (m) => urls.set(m.id, await this.resolveThumb(m))));
    return urls;
  }

  /**
   * Chemin de fer artwork, batched: `candidates[i]` is planche i's drawings, best first. ONE `Media`
   * query for all of them; per planche the first one with a `thumb` derivative wins (a .psd or .clip has
   * none) and ONLY that one is signed, its `thumb` (320w) and `web` (1280w) for the strip's srcset. No
   * `web` derivative → null, never the original. Signed per 5-minute window (S3 presignGetStable), so a
   * workspace reload keeps the same URLs and the browser cache holds.
   */
  async stripArt(candidates: string[][]): Promise<(PlancheArt | null)[]> {
    const ids = [...new Set(candidates.flat())];
    if (ids.length === 0) return candidates.map(() => null);
    const rows = (await this.prisma.media.findMany({ where: { id: { in: ids } } })) as unknown as MediaRow[];
    const byId = new Map(rows.map((m) => [m.id, m]));
    return Promise.all(
      candidates.map(async (list) => {
        const m = list.map((id) => byId.get(id)).find((x) => x?.variants?.thumb);
        if (!m) return null;
        const web = m.variants.web;
        return { thumb: await this.deliver(m, m.variants.thumb!, true), web: web ? await this.deliver(m, web, true) : null };
      }),
    );
  }

  /** Thumbnail from the media's `thumb` variant — public → as stored, private → short-lived signed;
   *  documents/psd have no thumb variant → null (FE renders a placeholder tile). */
  private async resolveThumb(media: MediaRow | undefined): Promise<string | null> {
    const key = media?.variants?.thumb;
    if (!media || !key) return null;
    return this.deliver(media, key);
  }

  /** Sign a variant key (fall back to `orig`); public media returns the stored URL as-is. */
  private async signVariant(media: MediaRow, variant: 'web' | 'orig'): Promise<string> {
    return this.deliver(media, media.variants?.[variant] ?? media.variants?.orig ?? media.bucketKey);
  }

  /** F-10 delivery of one stored key: public media as stored (its CDN URL), private signed short-lived.
   *  `stable` signs per 5-minute window, so repeated reads return the same URL. */
  private async deliver(media: MediaRow, key: string, stable = false): Promise<string> {
    if (media.visibility === 'public') return key;
    return stable ? this.s3.presignGetStable(key, SIGNED_URL_TTL()) : this.s3.presignGet(key, SIGNED_URL_TTL());
  }

  private async loadOwnReadyAssetMedia(accountId: string, mediaId: string): Promise<MediaRow> {
    const media = (await this.prisma.media.findUnique({ where: { id: mediaId } })) as unknown as MediaRow | null;
    if (!media || media.ownerId !== accountId) throw new BadRequestException('Média introuvable');
    if (media.kind !== 'asset') throw new BadRequestException("Le média n'est pas un fichier de projet");
    if (media.status !== 'ready') throw new BadRequestException("Le fichier n'est pas encore prêt");
    return media;
  }

  /** READ resolver — membership only (list/preview/versions). Writes use `resolveWritableProject`. */
  private async resolveMemberProject(accountId: string, slug: string) {
    const project = await this.prisma.project.findUnique({
      where: { slug, deletedAt: null },
      // CS-10 B-4: load groupRole/permissions, not just accountId — without them no gate is possible
      // downstream, which is exactly how the write routes below stayed open to any member.
      include: { work: { include: { creators: GROUP_GATE_CREATORS } } },
    });
    if (!project) throw new NotFoundException('Projet introuvable');
    if (!isMemberOf(project, accountId)) {
      if (project.visibility === 'public') throw new ForbiddenException('Réservé aux membres du projet');
      throw new NotFoundException('Projet introuvable');
    }
    return project;
  }

  /** WRITE resolver — membership AND « Écriture » (CS-10 D-2: the gate lives in the resolver, so a
   *  new by-slug write route is safe by default and cannot forget it). */
  private async resolveWritableProject(accountId: string, slug: string) {
    const project = await this.resolveMemberProject(accountId, slug);
    assertCanWrite(project, accountId);
    return project;
  }

  /** READ resolver — an asset with its project membership context + current link set. */
  private async loadMemberAsset(accountId: string, assetId: string) {
    const asset = await this.prisma.asset.findUnique({
      where: { id: assetId, project: { deletedAt: null } },
      include: {
        project: { include: { work: { include: { creators: GROUP_GATE_CREATORS } } } },
        pageLinks: { select: { pageId: true } },
      },
    });
    if (!asset) throw new NotFoundException('Fichier introuvable');
    const project = (asset as unknown as { project: ProjectWithCreators & { visibility: string } }).project;
    if (!isMemberOf(project, accountId)) {
      if (project.visibility === 'public') throw new ForbiddenException('Réservé aux membres du projet');
      throw new NotFoundException('Fichier introuvable');
    }
    // `project` comes back too: the /assets/:id write routes gate on it (CS-10 B-4).
    return asset as unknown as {
      id: string;
      projectId: string;
      type: AssetType;
      filename: string;
      currentVersion: number;
      mediaId: string;
      pageLinks: { pageId: string }[];
      project: ProjectWithCreators;
    };
  }

  /** WRITE resolver — same, AND « Écriture ». Every /assets/:id route that persists goes through it. */
  private async loadWritableAsset(accountId: string, assetId: string) {
    const asset = await this.loadMemberAsset(accountId, assetId);
    assertCanWrite(asset.project, accountId);
    return asset;
  }
}

/** Last decoded path segment of a URL → default filename for from-url imports. */
function lastPathSegment(url: string): string {
  try {
    const path = new URL(url).pathname;
    return decodeURIComponent(path.split('/').filter(Boolean).pop() ?? '');
  } catch {
    return '';
  }
}

