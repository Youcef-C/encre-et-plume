import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type {
  AssetItem,
  AutosaveDocumentRequest,
  ChapterScenarioResponse,
  AutosaveDocumentResponse,
  CaseCommentDto,
  CaseSummary,
  ApplyDecoupageRequest,
  CreateCaseCommentRequest,
  DecoupageProposal,
  DecoupageResult,
  DeleteCaseCommentResponse,
  EditorDocumentResponse,
  EditorTemplate,
  PlancheDocJson,
  ScenarioVersionHtmlResponse,
  SharePageResponse,
  SnapshotVersionRequest,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { MediaService, sanitizeScenarioHtml } from '../media/media.service';
import { S3StorageService } from '../media/s3-storage.service';
import { AssetsService } from './assets.service';
import { EditorGateway } from './editor.gateway';
import { decodeAnchorBytes, toCommentDto, type CommentRow } from './comment-mapper';
import { addScenarioContributor, compactDocument } from './scenario-compaction';
import * as Y from 'yjs';
import { isMemberOf } from './projects.service';
import { GROUP_GATE_CREATORS, assertCanWrite, hasGroupPermission } from './members.service';
import { viewingAs } from '../observability/request-context';

const HTML = 'text/html';

function webOrigin(): string {
  return (process.env['WEB_ORIGIN'] ?? 'http://localhost:3000').split(',')[0]!.trim();
}

/** URL-safe slug for the in-app scenario filename (create-when-none). */
function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'scenario'
  );
}

const escapeHtml = (s: string) => s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));

/** True when the editor HTML carries no visible content — empty string, whitespace, or empty
 *  paragraphs (`<p></p>`, `<p><br></p>`, `<p>&nbsp;</p>`). Guards create-when-none materialize so a
 *  stray on-mount/initial save (fired before the Yjs doc is populated) never burns v1 on an empty
 *  document — the classic "v1 empty / real content lands in v2" off-by-one. */
function isBlankHtml(html: string): boolean {
  return (html ?? '').replace(/<[^>]*>/g, '').replace(/&nbsp;/gi, '').trim() === '';
}

/** Convert plain text (.txt asset) into paragraph HTML for the editor seed (blank lines split paragraphs). */
function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((block) => `<p>${block.split('\n').map(escapeHtml).join('<br>')}</p>`)
    .join('');
}

/** Recursively collect plain text from a TipTap node projection (sibling paragraphs on their own lines). */
export function plainText(node: unknown): string {
  const n = node as { text?: string; content?: unknown[] };
  if (typeof n?.text === 'string') return n.text;
  if (Array.isArray(n?.content)) {
    const blocks = n.content.some((c) => (c as { type?: string })?.type === 'paragraph');
    return n.content.map(plainText).join(blocks ? '\n' : '');
  }
  return '';
}

/** Project the stored PlancheDoc JSON to the story-shaped cases[] (the PUB-1-exploitable artifact; the 5F
 *  scenario exports read it too). */
export function deriveCases(contentJson: PlancheDocJson | null): CaseSummary[] {
  const content = (contentJson as { content?: unknown[] } | null)?.content;
  if (!Array.isArray(content)) return [];
  const cases: CaseSummary[] = [];
  let i = 0;
  for (const block of content) {
    const b = block as { type?: string; attrs?: { no?: number }; content?: unknown[] };
    if (b?.type !== 'caseBlock') continue;
    i += 1;
    const children = Array.isArray(b.content) ? b.content : [];
    const description = children.filter((c) => (c as { type?: string }).type === 'caseDescription').map(plainText).join('\n');
    const dialogue = children.filter((c) => (c as { type?: string }).type === 'caseDialogue').map(plainText).join('\n');
    cases.push({ no: b.attrs?.no ?? i, description, dialogue });
  }
  return cases;
}

/** Studio 1B découpage — a node's text, inline runs joined as written, blocks (paragraphs, the
 *  description and the dialogue) apart by a space. */
function blockText(node: unknown): string {
  const n = node as { type?: string; text?: string; content?: unknown[] };
  if (typeof n?.text === 'string') return n.text;
  return Array.isArray(n?.content) ? n.content.map(blockText).join(n.type === 'paragraph' ? '' : ' ') : '';
}

/** The same, read from the live CRDT (y-prosemirror: an XmlElement per node, XmlText for inline runs). */
function yBlockText(node: unknown): string {
  if (node instanceof Y.XmlText) return (node.toDelta() as { insert?: unknown }[]).map((d) => (typeof d.insert === 'string' ? d.insert : '')).join('');
  if (node instanceof Y.XmlElement) return node.toArray().map(yBlockText).join(node.nodeName === 'paragraph' ? '' : ' ');
  return '';
}

const EXCERPT_MAX = 90;
/** One line: whitespace collapsed, cut on a word boundary with « … » past EXCERPT_MAX characters. */
function excerpt(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= EXCERPT_MAX) return t;
  const cut = t.slice(0, EXCERPT_MAX);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : EXCERPT_MAX)}…`;
}

/** A chapter is tens of planches; a scenario cut into hundreds of blocks is a mistake, not a chapter. */
const DECOUPAGE_MAX = 200;

/** What a proposal was computed from: the chapter's planche count (the numbers it showed) + its blocks. */
function decoupageRevision(count: number, blocks: string[]): string {
  return `${count}.${createHash('sha256').update(blocks.join('\n')).digest('hex').slice(0, 16)}`;
}

/** The slice of Prisma the cut reads through: the service's client, or the transaction under the lock. */
type DecoupageDb = Pick<PrismaService, 'scenarioDocument' | 'scenarioUpdate' | 'asset'>;

type LinkedAsset = { id: string; filename: string; currentVersion: number };
type DocProject = { id: string; slug: string; title: string; ownerId: string; work: { creators: { accountId: string }[] } | null };

// Comments ride with their correction tag; `resolvedById` feeds the Studio 2B « Résolu par … » line.
const COMMENT_INCLUDE = {
  author: { select: { displayName: true } },
  correction: { select: { id: true, status: true, assigneeId: true, resolvedById: true } },
} as const;

/** Studio 2B — the blank first version of a chapter scenario (one empty case, read as prose). */
const BLANK_HTML = '<p></p>';
const BLANK_DOC = { type: 'doc', content: [{ type: 'caseBlock', attrs: { no: 1 }, content: [{ type: 'caseDescription', content: [{ type: 'paragraph' }] }, { type: 'caseDialogue', content: [{ type: 'paragraph' }] }] }] };
const VERSION_HTML_CAP = 2 * 1024 * 1024;

// CS-10 — every editor WRITE additionally requires « Écriture »; membership alone is not enough.
// Reads and comments stay member-gated (a comment is a separate affordance, not « Écriture »).
// D-2: that gate now lives INSIDE `resolveWritablePage`, not at each route — `assertCanWrite` itself
// stays a single definition in members.service.ts, shared with the CS-3 asset routes.

/**
 * CS-4 collaborative script editor — the working-draft store (ScenarioDocument) bound 1:1 to a CS-3
 * `scenario` asset. Autosave writes the draft IN PLACE (never bumps the version); the explicit
 * "new version" action snapshots a CS-3 AssetVersion. Every route is member-gated (page → project →
 * member); non-member/absent → 404, no existence leak (CS-3 pattern). The API never decodes CRDT bytes.
 */
@Injectable()
export class ScenarioDocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly assets: AssetsService,
    private readonly gateway: EditorGateway,
    private readonly s3: S3StorageService,
  ) {}

  async getDocument(accountId: string, pageId: string, assetId?: string): Promise<EditorDocumentResponse> {
    const page = await this.resolveMemberPage(accountId, pageId);
    const { plancheNo, total } = await this.derivePlanche(page);
    const asset = await this.resolveEditorAsset(page, assetId);
    // Feedback 2026-09-01 — gates the editor's « Corrections dessin » link (the /revision screen is
    // dessin-only). Types mirror SURFACE_BY_TYPE's dessin surface (corrections.service.ts).
    const dessinLinks = await this.prisma.assetPageLink.count({
      where: { pageId: page.id, asset: { type: { in: ['dessin', 'page'] } } },
    });
    // Feedback round 2 (2026-09-01) — members ride along so the comment cards can (re)assign a
    // correction without a second fetch. Same assembly as CorrectionsService.getReview.
    const members = await this.memberList(page.project as never);
    const docPayload = await this.documentPayload(accountId, asset);

    return {
      pageId: page.id,
      pageTitle: page.title,
      plancheNo,
      total,
      project: { slug: page.project.slug, title: page.project.title },
      chapter: page.chapter ? { id: page.chapter.id, number: page.chapter.number, title: page.chapter.title } : null,
      asset: asset ? { id: asset.id, filename: asset.filename, currentVersion: asset.currentVersion } : null,
      ...docPayload,
      hasDessin: dessinLinks > 0,
      members,
      canMerge: hasGroupPermission(page.project as never, accountId, 'fusion'),
    };
  }

  // ── Studio 2B — the chapter's continuous scenario ─────────────────────────────
  // Same document store as a planche; only the scope differs: chapter → project instead of page →
  // project, and the asset is the chapter-scoped `scenario` file instead of a page link.

  /** Opens the chapter scenario, creating it on first open when the caller holds « Écriture » (a reader
   *  of a never-written chapter gets `asset: null`). */
  async getChapterScenario(accountId: string, chapterId: string): Promise<ChapterScenarioResponse> {
    const { chapter, project } = await this.resolveMemberChapter(accountId, chapterId);
    let asset = await this.findChapterScenario(chapterId);
    // Task 25: an admin viewing the site as a writer only reads (no asset, version or notification in their name).
    if (!asset && hasGroupPermission(project as never, accountId, 'ecriture') && !viewingAs()) asset = await this.createChapterScenario(accountId, chapter, project);
    const [members, docPayload] = await Promise.all([this.memberList(project), this.documentPayload(accountId, asset)]);
    return {
      project: { slug: project.slug, title: project.title },
      chapter: { id: chapter.id, number: chapter.number, title: chapter.title },
      asset: asset ? { id: asset.id, filename: asset.filename, currentVersion: asset.currentVersion } : null,
      ...docPayload,
      members,
      canMerge: hasGroupPermission(project as never, accountId, 'fusion'),
    };
  }

  async autosaveChapter(accountId: string, chapterId: string, body: AutosaveDocumentRequest): Promise<AutosaveDocumentResponse> {
    const { asset } = await this.resolveChapterAsset(accountId, chapterId, true);
    await this.compactInto(accountId, asset, body);
    return { savedAt: new Date().toISOString(), materialized: null };
  }

  async snapshotChapter(accountId: string, chapterId: string, body: SnapshotVersionRequest): Promise<AssetItem> {
    const { project, asset } = await this.resolveChapterAsset(accountId, chapterId, true);
    return this.snapshotAsset(accountId, project.slug, asset, body, hasGroupPermission(project as never, accountId, 'fusion'));
  }

  async addChapterComment(accountId: string, chapterId: string, caseNo: number, body: CreateCaseCommentRequest): Promise<CaseCommentDto> {
    const { asset } = await this.resolveChapterAsset(accountId, chapterId, false);
    return this.commentOn(accountId, asset, caseNo, body);
  }

  async deleteChapterComment(accountId: string, chapterId: string, commentId: string): Promise<DeleteCaseCommentResponse> {
    const { asset } = await this.resolveChapterAsset(accountId, chapterId, false);
    return this.uncomment(accountId, asset, commentId);
  }

  // ── Studio 1B « Découper depuis le scénario du chapitre » ─────────────────────
  // « lit la prose du chapitre et propose une planche par bloc »: a block is one caseBlock of the stored
  // chapter scenario. Read from the last autosave; the live CRDT state never reaches the API.

  /** The non-empty blocks of the chapter scenario, as excerpts. Never creates the scenario.
   *
   *  Freshness: every open editor's edits are stored as `ScenarioUpdate` rows the moment the gateway
   *  relays them, while `contentJson` only follows the ~5 s autosave. So the blocks come from the merged
   *  CRDT (stored state + pending rows), read-only (folding them in stays the editors' and the queue's
   *  job); the projection is the fallback for a document no editor has opened yet (empty CRDT). */
  private async chapterBlocks(chapterId: string, db: DecoupageDb = this.prisma): Promise<string[]> {
    const asset = await this.findChapterScenario(chapterId, db);
    const doc = asset
      ? await db.scenarioDocument.findUnique({ where: { assetId: asset.id }, select: { id: true, contentJson: true, ydocState: true } })
      : null;
    if (!doc) return [];
    const pending = await db.scenarioUpdate.findMany({ where: { documentId: doc.id }, select: { update: true }, orderBy: { id: 'asc' } });
    const parts: Uint8Array[] = [doc.ydocState, ...pending.map((r) => r.update)].filter((u) => !!u && u.length > 0) as Uint8Array[];
    let live: unknown[] = [];
    if (parts.length) {
      const ydoc = new Y.Doc();
      try {
        Y.applyUpdate(ydoc, Y.mergeUpdates(parts));
        live = ydoc.getXmlFragment('default').toArray().filter((n) => n instanceof Y.XmlElement && n.nodeName === 'caseBlock');
      } catch {
        live = []; // an unloadable state never breaks the cut: the projection stands in
      }
    }
    const projected = (doc.contentJson as { content?: unknown[] } | null)?.content;
    const texts = live.length
      ? live.map(yBlockText)
      : Array.isArray(projected)
        ? projected.filter((b) => (b as { type?: string })?.type === 'caseBlock').map(blockText)
        : [];
    return texts.map(excerpt).filter(Boolean);
  }

  /** GET /chapters/:id/scenario/decoupage — member read: what « Découper » would add, and its revision. */
  async proposeDecoupage(accountId: string, chapterId: string): Promise<DecoupageProposal> {
    await this.resolveMemberChapter(accountId, chapterId);
    const [blocks, count] = await Promise.all([this.chapterBlocks(chapterId), this.prisma.page.count({ where: { chapterId } })]);
    return { blocks, revision: decoupageRevision(count, blocks) };
  }

  /**
   * POST /chapters/:id/scenario/decoupage — an « Écriture » write: one planche per block, appended after
   * the chapter's last one (R8-1 dense positions), at Scénario, titled with its excerpt.
   *
   * Race-free and idempotent: the chapter row is locked (SELECT … FOR UPDATE, transaction-scoped, so it
   * holds under PgBouncer) before anything is read; a key already applied returns its first result; the
   * blocks and the planche count are re-read under the lock and must still be the ones the dialog showed
   * (409 otherwise), so a second concurrent cut, or an edit since, never appends a stale or doubled cut.
   */
  async applyDecoupage(accountId: string, chapterId: string, body: ApplyDecoupageRequest): Promise<DecoupageResult> {
    const { project } = await this.resolveMemberChapter(accountId, chapterId);
    assertCanWrite(project as never, accountId);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Chapter" WHERE id = ${chapterId}::uuid FOR UPDATE`;
      const done = await tx.chapterDecoupage.findUnique({ where: { chapterId_key: { chapterId, key: body.key } }, select: { created: true } });
      if (done) return { created: done.created };

      const [blocks, count] = await Promise.all([this.chapterBlocks(chapterId, tx), tx.page.count({ where: { chapterId } })]);
      const [shownCount] = body.revision.split('.');
      if (decoupageRevision(count, blocks) !== body.revision) {
        throw new ConflictException(
          String(count) !== shownCount ? 'Le chapitre a changé : relisez la proposition.' : 'Le scénario a changé : relisez la proposition.',
        );
      }
      if (blocks.length === 0) throw new BadRequestException('Le scénario du chapitre est vide : écrivez-le avant de le découper.');
      if (blocks.length > DECOUPAGE_MAX) throw new BadRequestException(`Le scénario compte plus de ${DECOUPAGE_MAX} blocs : découpez-le en plusieurs chapitres.`);
      await tx.page.createMany({
        data: blocks.map((title, i) => ({
          projectId: project.id,
          chapterId,
          title,
          stage: 'scenario' as const,
          position: count + i,
          fileTags: [],
          linkedFileIds: [],
          createdById: accountId, // CS-10 D-1: the delete gate reads it back
        })),
      });
      await tx.chapterDecoupage.create({ data: { chapterId, key: body.key, authorId: accountId, created: blocks.length } });
      return { created: blocks.length };
    });
  }

  /** One version of the chapter scenario as sanitized HTML — the read-only view and the compare modal
   *  (the planche editor gets these from the page-keyed review payload). */
  async chapterVersionHtml(accountId: string, chapterId: string, version: number): Promise<ScenarioVersionHtmlResponse> {
    const { asset } = await this.resolveChapterAsset(accountId, chapterId, false);
    const row = await this.prisma.assetVersion.findUnique({ where: { assetId_version: { assetId: asset.id, version } }, select: { mediaId: true } });
    if (!row) throw new NotFoundException('Version introuvable');
    const m = await this.prisma.media.findUnique({ where: { id: row.mediaId }, select: { bucketKey: true, contentType: true } });
    if (!m || (m.contentType !== HTML && m.contentType !== 'text/plain')) return { html: null };
    const buf = await this.s3.getObjectBuffer(m.bucketKey);
    if (buf.length > VERSION_HTML_CAP) return { html: null };
    // Security: editor HTML is member-supplied and the FE renders it via dangerouslySetInnerHTML.
    const text = buf.toString('utf8');
    return { html: sanitizeScenarioHtml(m.contentType === HTML ? text : textToHtml(text)) };
  }

  async autosave(accountId: string, pageId: string, body: AutosaveDocumentRequest, assetId?: string): Promise<AutosaveDocumentResponse> {
    const page = await this.resolveWritablePage(accountId, pageId);
    const ydoc = Buffer.from(body.ydocState, 'base64');
    const asset = await this.resolveEditorAsset(page, assetId);
    // Item 20/26 — persist the chosen scheme in place. `undefined` (older client) leaves it untouched
    // on update, and defaults to 'manga' at create.
    const template = body.template;

    if (asset) {
      await this.compactInto(accountId, asset, body);
      return { savedAt: new Date().toISOString(), materialized: null };
    }

    // Create-when-none: materialize a scenario asset from the draft HTML, link it to the card, seed the doc.
    // Guard: NEVER materialize an empty document. A stray on-mount/initial save (before the imported
    // initialHtml / typed content reaches the Yjs doc) would otherwise create an empty v1 and shift the
    // real first content into v2. Skip; the next save with real content materializes v1 correctly.
    if (isBlankHtml(body.html)) return { savedAt: new Date().toISOString(), materialized: null };
    const media = await this.media.ingestAsset(accountId, Buffer.from(body.html, 'utf8'), HTML);
    const filename = await this.uniqueScenarioFilename(page.projectId, page.title);
    const created = await this.assets.createAsset(accountId, page.project.slug, { mediaId: media.id, filename, type: 'scenario' });
    // The card's own first draft replaces nothing: a direct link even without « Fusion » (CS-19 Q3), or the draft
    // would vanish on the next open and every save would materialize another file.
    await this.assets.linkToPage(accountId, created.id, { pageId, type: 'scenario' }, { direct: true });
    // Follow-up 7 — this branch cuts v1, so the doc is born already versioned. `updatedAt` is pinned
    // to the same instant as `versionedAt`: Prisma's auto-@updatedAt lands a hair later and the fresh
    // draft would read as unsaved from birth.
    const versionedAt = new Date();
    const doc = await this.prisma.scenarioDocument.create({
      data: { assetId: created.id, ydocState: ydoc, contentJson: body.contentJson as never, versionedAt, updatedAt: versionedAt, contributorIds: [accountId], ...(template ? { template } : {}) },
    });

    this.gateway.emitMaterialized(pageId, created.id); // pre-materialization clients rejoin the asset room
    return { savedAt: new Date().toISOString(), materialized: { assetId: created.id, filename: created.filename, documentId: doc.id } };
  }

  async snapshotVersion(accountId: string, pageId: string, body: SnapshotVersionRequest, assetId?: string): Promise<AssetItem> {
    const page = await this.resolveWritablePage(accountId, pageId);
    const asset = await this.resolveEditorAsset(page, assetId);
    if (!asset) throw new BadRequestException('Aucun scénario à versionner');
    return this.snapshotAsset(accountId, page.project.slug, asset, body, hasGroupPermission(page.project as never, accountId, 'fusion'));
  }

  /** `canMerge` = the caller holds « Fusion » (their snapshot integrates; CS-19). */
  private async snapshotAsset(accountId: string, slug: string, asset: LinkedAsset, body: SnapshotVersionRequest, canMerge: boolean): Promise<AssetItem> {
    // Fb-6 — dedupe guard: autosave writes the draft in place but does NOT bump the head; a re-click of
    // "Enregistrer une nouvelle version" without edits would otherwise clone the head (V3 == V4). If this
    // snapshot's bytes equal the current head version's (only comparable when the head is text/html — an
    // imported .docx/.txt head is never byte-equal to editor HTML), create nothing and return the head.
    const duplicate = await this.duplicatedVersion(accountId, asset, body.html, canMerge);
    if (duplicate) {
      const item = await this.assets.getAssetItem(asset.id);
      return duplicate.status === 'proposee' ? { ...item, proposedVersion: duplicate.version } : item; // CS-19: still waiting
    }
    const media = await this.media.ingestAsset(accountId, Buffer.from(body.html, 'utf8'), HTML);
    // Item 22 — carry the optional note onto the AssetVersion (omit the key entirely when absent).
    const note = body.note?.trim();
    const version = await this.assets.addVersion(accountId, slug, asset.id, { mediaId: media.id, ...(note ? { note } : {}) });
    // Follow-up 7 — the draft now matches the version just cut: stamp `versionedAt` and pin `updatedAt`
    // to the same instant, so `WorkspacePage.scenarioUnsaved` is false until the next real edit.
    // updateMany (not update): a scenario asset versioned outside the editor may have no document row.
    const versionedAt = new Date();
    await this.prisma.scenarioDocument.updateMany({ where: { assetId: asset.id }, data: { versionedAt, updatedAt: versionedAt } });
    return version;
  }

  async addComment(accountId: string, pageId: string, caseNo: number, body: CreateCaseCommentRequest, assetId?: string): Promise<CaseCommentDto> {
    const page = await this.resolveMemberPage(accountId, pageId);
    return this.commentOn(accountId, await this.resolveEditorAsset(page, assetId), caseNo, body);
  }

  private async commentOn(accountId: string, asset: LinkedAsset | null, caseNo: number, body: CreateCaseCommentRequest): Promise<CaseCommentDto> {
    const text = (body.text ?? '').trim();
    if (!text) throw new BadRequestException('Le commentaire ne peut pas être vide');
    const doc = asset ? await this.prisma.scenarioDocument.findUnique({ where: { assetId: asset.id }, select: { id: true } }) : null;
    if (!doc) throw new BadRequestException("Enregistrez d'abord le scénario");

    // Item 5 — persist the optional highlighted-range anchor. A range needs both bounds AND from<to;
    // otherwise it's a plain case-level comment (nulls).
    const hasRange = typeof body.anchorFrom === 'number' && typeof body.anchorTo === 'number' && body.anchorFrom < body.anchorTo;
    const quote = body.quote?.trim();
    // CS-22 — the durable Yjs relative anchor for the same range. Validated (base64 + 512-byte cap) and
    // stored as opaque bytes; never decoded here. Only meaningful with a range, like the quote.
    const relFrom = decodeAnchorBytes(body.anchorRelFrom);
    const relTo = decodeAnchorBytes(body.anchorRelTo);
    const created = await this.prisma.scenarioComment.create({
      data: {
        documentId: doc.id,
        caseNo,
        authorId: accountId,
        text,
        anchorFrom: hasRange ? body.anchorFrom! : null,
        anchorTo: hasRange ? body.anchorTo! : null,
        quote: hasRange && quote ? quote : null,
        anchorRelFrom: hasRange ? relFrom : null,
        anchorRelTo: hasRange ? relTo : null,
        // Fb-7 — stamp the version the comment was filed against (head at creation).
        version: asset?.currentVersion ?? null,
      },
      include: COMMENT_INCLUDE,
    });
    const dto = this.toCommentDto(created as never);
    this.gateway.emitComment(asset!.id, dto);
    return dto;
  }

  /**
   * CS-15 — author-only delete of a scenario comment. Member-gated to reach the document (404, no leak);
   * 404 before 403 so a non-author probing a bogus/foreign id learns nothing (404), while probing a real
   * comment they don't own gets 403. On success the deletion fans out to peers over the /editor room.
   */
  async deleteComment(accountId: string, pageId: string, commentId: string, assetId?: string): Promise<DeleteCaseCommentResponse> {
    const page = await this.resolveMemberPage(accountId, pageId);
    return this.uncomment(accountId, await this.resolveEditorAsset(page, assetId), commentId);
  }

  private async uncomment(accountId: string, asset: LinkedAsset | null, commentId: string): Promise<DeleteCaseCommentResponse> {
    const doc = asset ? await this.prisma.scenarioDocument.findUnique({ where: { assetId: asset.id }, select: { id: true } }) : null;
    if (!doc) throw new NotFoundException('Commentaire introuvable');
    const comment = await this.prisma.scenarioComment.findFirst({ where: { id: commentId, documentId: doc.id }, select: { id: true, authorId: true } });
    if (!comment) throw new NotFoundException('Commentaire introuvable'); // unknown id, another document's comment, or a re-delete
    if (comment.authorId !== accountId) throw new ForbiddenException('Seul l’auteur peut supprimer ce commentaire');
    await this.prisma.scenarioComment.delete({ where: { id: commentId } });
    this.gateway.emitCommentDeleted(asset!.id, commentId);
    return { id: commentId };
  }

  async share(accountId: string, pageId: string): Promise<SharePageResponse> {
    const page = await this.resolveMemberPage(accountId, pageId);
    return { url: `${webOrigin()}/projet/${page.project.slug}/editeur/${page.id}` };
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  /** The project members (owner included, deduped) — the « Assignée à » picker on comment cards. */
  private async memberList(project: Pick<DocProject, 'ownerId' | 'work'>): Promise<{ accountId: string; displayName: string }[]> {
    const ids = new Set<string>([project.ownerId, ...(project.work?.creators.map((c) => c.accountId) ?? [])]);
    const rows = await this.prisma.account.findMany({ where: { id: { in: [...ids] } }, select: { id: true, displayName: true } });
    return rows.map((m) => ({ accountId: m.id, displayName: m.displayName }));
  }

  /** The document half of an editor payload: the persisted draft + comments, or the asset's blob as a
   *  seed when it was never opened in the editor, or nothing for a blank card. */
  private async documentPayload(accountId: string, asset: LinkedAsset | null) {
    const out = {
      documentId: null as string | null,
      ydocState: null as string | null,
      contentJson: null as PlancheDocJson | null,
      initialHtml: null as string | null,
      cases: [] as CaseSummary[],
      comments: [] as CaseCommentDto[],
      template: null as EditorTemplate | null,
    };
    if (!asset) return out;
    const doc = await this.prisma.scenarioDocument.findUnique({
      where: { assetId: asset.id },
      select: { id: true, contentJson: true, ydocState: true, template: true, comments: { include: COMMENT_INCLUDE, orderBy: { createdAt: 'asc' } } },
    });
    if (!doc) {
      // Asset exists but was never opened in the editor: seed from its current blob (.txt/.docx).
      out.initialHtml = await this.assetInitialHtml(accountId, asset.id);
      return out;
    }
    out.contentJson = doc.contentJson as PlancheDocJson;
    // F-I7 — ship the persisted CRDT bytes on the initial load so the client can hydrate the Yjs
    // doc BEFORE the editor binds (deterministic; no empty-default caseBlock racing the WS sync).
    out.ydocState = doc.ydocState && doc.ydocState.length > 0 ? Buffer.from(doc.ydocState).toString('base64') : null;
    out.documentId = doc.id;
    out.template = (doc.template as EditorTemplate) ?? 'manga';
    out.comments = doc.comments.map((c) => this.toCommentDto(c as never));
    out.cases = deriveCases(out.contentJson);
    return out;
  }

  /** Edit-existing (or a subsequent autosave): update the draft in place; NEVER touch AssetVersion. */
  private async compactInto(accountId: string, asset: LinkedAsset, body: AutosaveDocumentRequest): Promise<void> {
    const ydoc = Buffer.from(body.ydocState, 'base64');
    // Item 20/26 — persist the chosen scheme in place; `undefined` (older client) leaves it untouched.
    const template = body.template;
    const existing = await this.prisma.scenarioDocument.findUnique({ where: { assetId: asset.id }, select: { id: true } });
    if (existing) {
      // CS-21 — compaction, not "save": merge the pending gateway updates into the client's state and
      // delete exactly the rows merged. The blanket `deleteMany({ documentId })` this replaced dropped
      // anything that arrived mid-transaction; on the idle timer that is routine. See scenario-compaction.ts.
      await compactDocument(this.prisma, existing.id, { state: ydoc, contentJson: body.contentJson, ...(template ? { template } : {}) });
      await addScenarioContributor(this.prisma, existing.id, accountId); // CS-12 ruling: who wrote in the draft
    } else {
      await this.prisma.scenarioDocument.create({
        data: { assetId: asset.id, ydocState: ydoc, contentJson: body.contentJson as never, contributorIds: [accountId], ...(template ? { template } : {}) },
      });
    }
  }

  /** Chapter → its project (chapters hang off the work, 1:1 with the project) + membership; unknown or
   *  non-member → 404 (no leak). */
  private async resolveMemberChapter(accountId: string, chapterId: string) {
    const chapter = await this.prisma.chapter.findUnique({ where: { id: chapterId }, select: { id: true, number: true, title: true, workId: true } });
    const project = chapter
      ? ((await this.prisma.project.findFirst({
          where: { workId: chapter.workId, deletedAt: null },
          select: { id: true, slug: true, title: true, ownerId: true, deletedAt: true, work: { select: { creators: GROUP_GATE_CREATORS } } },
        })) as DocProject | null)
      : null;
    if (!chapter || !project || !isMemberOf(project as never, accountId)) throw new NotFoundException('Chapitre introuvable');
    return { chapter, project };
  }

  /** The chapter's scenario asset for a read (member) or a write (« Écriture »). Writes and comments
   *  need it to exist — the GET creates it for any writer, so a 404 here means "nobody opened it". */
  private async resolveChapterAsset(accountId: string, chapterId: string, write: boolean) {
    const { project } = await this.resolveMemberChapter(accountId, chapterId);
    if (write) assertCanWrite(project as never, accountId);
    const asset = await this.findChapterScenario(chapterId);
    if (!asset) throw new NotFoundException('Scénario introuvable');
    return { project, asset };
  }

  /** The chapter scenario = its OLDEST chapter-scoped `scenario` file (an imported .docx counts). */
  private async findChapterScenario(chapterId: string, db: Pick<PrismaService, 'asset'> = this.prisma): Promise<LinkedAsset | null> {
    return (await db.asset.findFirst({
      where: { chapterId, kind: 'scenario' },
      orderBy: { createdAt: 'asc' },
      select: { id: true, filename: true, currentVersion: true },
    })) as LinkedAsset | null;
  }

  /** v1 is a blank page so the document has a CS-3 asset (versions, Fichiers, the editor room) from the
   *  first keystroke. ponytail: two writers opening a fresh chapter in the same instant can each create
   *  one; `findChapterScenario` always picks the oldest, so the next open converges. Add a unique index on
   *  (chapterId, kind) if that ever shows up. `seed` (Studio 6B « Dupliquer » a novel chapter) starts the
   *  draft from another chapter's stored state instead of a blank page. */
  async createChapterScenario(
    accountId: string,
    chapter: { id: string; number: number },
    project: DocProject,
    seed?: { ydocState: Uint8Array; contentJson: unknown; contributorIds?: string[] },
  ): Promise<LinkedAsset> {
    const media = await this.media.ingestAsset(accountId, Buffer.from(BLANK_HTML, 'utf8'), HTML);
    const filename = await this.uniqueScenarioFilename(project.id, `chapitre-${chapter.number}`);
    const created = await this.assets.createAsset(accountId, project.slug, { mediaId: media.id, filename, kind: 'scenario', chapterId: chapter.id, note: 'Création du scénario' });
    await this.prisma.scenarioDocument.create({
      data: {
        assetId: created.id,
        ydocState: seed ? Buffer.from(seed.ydocState) : Buffer.alloc(0),
        contentJson: (seed?.contentJson ?? BLANK_DOC) as never,
        template: 'prose',
        // A seeded draft carries the seed's writers: its text is theirs too.
        contributorIds: [...new Set([accountId, ...(seed?.contributorIds ?? [])])],
      },
    });
    return { id: created.id, filename: created.filename, currentVersion: created.currentVersion };
  }

  /** Fb-6 — the version this editor snapshot would duplicate byte for byte, or null. Compared against the
   *  head, or, for a caller WITHOUT « Fusion », their own pending proposal newer than it (CS-19: their
   *  snapshot leaves the head in place, so re-clicking would otherwise stack identical proposals). A Fusion
   *  holder's snapshot integrates, so only the head can be its duplicate. Only text/html media compare; a
   *  binary one is treated as always-different. */
  private async duplicatedVersion(accountId: string, asset: LinkedAsset, html: string, canMerge: boolean): Promise<{ version: number; status: string } | null> {
    const head = { version: asset.currentVersion };
    const latest = await this.prisma.assetVersion.findFirst({
      where: canMerge
        ? { assetId: asset.id, ...head }
        : { assetId: asset.id, OR: [head, { status: 'proposee', authorId: accountId, version: { gt: asset.currentVersion } }] },
      orderBy: { version: 'desc' },
      select: { version: true, status: true, mediaId: true },
    });
    if (!latest) return null;
    const media = await this.prisma.media.findUnique({ where: { id: latest.mediaId }, select: { bucketKey: true, contentType: true } });
    if (!media || media.contentType !== HTML) return null;
    const bytes = await this.s3.getObjectBuffer(media.bucketKey);
    return bytes.equals(Buffer.from(html, 'utf8')) ? latest : null;
  }

  /** READ resolver — page + membership; unknown OR non-member → 404 (no existence leak — the editor
   *  is reachable only to members). Reads and comments use this; writes use `resolveWritablePage`. */
  private async resolveMemberPage(accountId: string, pageId: string) {
    const page = await this.prisma.page.findUnique({
      where: { id: pageId, project: { deletedAt: null } },
      select: {
        id: true,
        title: true,
        projectId: true,
        chapterId: true,
        createdAt: true,
        // CS-10: the group columns ride along (mirrors pages.service.loadMemberPage) so the write
        // paths can gate on « Écriture » through the shared hasGroupPermission seam.
        project: {
          select: {
            id: true,
            slug: true,
            title: true,
            ownerId: true,
            deletedAt: true,
            work: { select: { creators: GROUP_GATE_CREATORS } },
          },
        },
        chapter: { select: { id: true, number: true, title: true } },
      },
    });
    if (!page || !isMemberOf(page.project as never, accountId)) throw new NotFoundException('Carte introuvable');
    return page as typeof page & {
      title: string;
      projectId: string;
      chapterId: string | null;
      createdAt: Date;
      project: { id: string; slug: string; title: string };
      chapter: { id: string; number: number; title: string } | null;
    };
  }

  /** WRITE resolver — membership AND « Écriture », enforced here (CS-10 D-2) so a new editor write
   *  route is gated by construction instead of by remembering to call `assertCanWrite`. */
  private async resolveWritablePage(accountId: string, pageId: string) {
    const page = await this.resolveMemberPage(accountId, pageId);
    assertCanWrite(page.project, accountId);
    return page;
  }

  /** plancheNo = 1-based position among chapter siblings (createdAt asc, id tie-break); total = count. */
  private async derivePlanche(page: { id: string; projectId: string; chapterId: string }): Promise<{ plancheNo: number; total: number }> {
    const siblings = await this.prisma.page.findMany({
      where: { projectId: page.projectId, chapterId: page.chapterId },
      select: { id: true, createdAt: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const idx = siblings.findIndex((s) => s.id === page.id);
    return { plancheNo: idx + 1, total: siblings.length };
  }

  /**
   * D9 — the ONE resolver shared by all editor entry points. With an explicit `assetId`, load that asset
   * and 404 (no leak) unless it belongs to the page's project AND is a `scenario`|`texte` type (opening a
   * CHOSEN file). Without it, fall back to the round-1 linked-scenario resolution. Membership is already
   * gated by the caller's `resolveMemberPage`.
   */
  private async resolveEditorAsset(page: { id: string; projectId: string }, assetId?: string): Promise<LinkedAsset | null> {
    if (!assetId) return this.findLinkedScenarioAsset(page.id);
    const asset = await this.prisma.asset.findFirst({
      where: { id: assetId, projectId: page.projectId, type: { in: ['scenario', 'texte'] } },
      select: { id: true, filename: true, currentVersion: true },
    });
    if (!asset) throw new NotFoundException('Fichier introuvable');
    return asset as LinkedAsset;
  }

  /** First scenario link (createdAt asc); falls back to a texte link — mirrors the modal's Scénario section. */
  private async findLinkedScenarioAsset(pageId: string): Promise<LinkedAsset | null> {
    for (const type of ['scenario', 'texte'] as const) {
      const link = await this.prisma.assetPageLink.findFirst({
        where: { pageId, asset: { type } },
        orderBy: { createdAt: 'asc' },
        select: { asset: { select: { id: true, filename: true, currentVersion: true } } },
      });
      if (link) return link.asset as LinkedAsset;
    }
    return null;
  }

  /** `scenario-<title-slug>.html`, deduped `-2`, `-3`… against @@unique([projectId, filename]) so the
   *  createAsset re-import branch is never accidentally triggered (D5). */
  private async uniqueScenarioFilename(projectId: string, title: string): Promise<string> {
    const base = `scenario-${slugify(title)}`;
    for (let n = 1; ; n++) {
      const filename = n === 1 ? `${base}.html` : `${base}-${n}.html`;
      const taken = await this.prisma.asset.findUnique({ where: { projectId_filename: { projectId, filename } }, select: { id: true } });
      if (!taken) return filename;
    }
  }

  /** Seed HTML for an asset that exists but has no ScenarioDocument yet — reuses the CS-3 preview path
   *  (.txt → paragraphs, .docx → sanitized HTML derivative). */
  private async assetInitialHtml(accountId: string, assetId: string): Promise<string | null> {
    try {
      const preview = await this.assets.getPreview(accountId, assetId);
      if (preview.mode === 'text' && preview.text) return textToHtml(preview.text);
      if (preview.mode === 'html' && preview.html) return preview.html;
    } catch {
      // A missing/processing blob just means "start blank" — never fail the editor open.
    }
    return null;
  }

  private toCommentDto(c: CommentRow): CaseCommentDto {
    return toCommentDto(c);
  }
}
