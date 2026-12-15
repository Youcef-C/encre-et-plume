import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type {
  AssetItem,
  AutosaveDocumentResponse,
  CaseCommentDto,
  ChapterScenarioResponse,
  DecoupageProposal,
  DecoupageResult,
  ScenarioVersionHtmlResponse,
  DeleteCaseCommentResponse,
  EditorDocumentResponse,
  SharePageResponse,
} from '@encre-et-plume/shared';
import { SessionGuard, type AuthRequest } from '../auth/guards/session.guard';
import { ScenarioDocumentsService } from './scenario-documents.service';
import { ApplyDecoupageDto, AutosaveDocumentDto, CreateCaseCommentDto, SnapshotVersionDto } from './dto/editor.dto';

/**
 * CS-4 collaborative script editor routes, rooted at /pages (matches the CS-2 PagesController style).
 * Every route is member-gated in the service (page → project → member; non-member/absent → 404).
 * The file dropdown reuses the existing GET /projects/:slug/assets (no route added here).
 */
@Controller('pages')
@UseGuards(SessionGuard)
export class ScenarioDocumentsController {
  constructor(private readonly scenarios: ScenarioDocumentsService) {}

  /** Structured planche document for the editor (asset binding, contentJson, cases, comments).
   *  Optional `?asset=<id>` opens a CHOSEN scenario/texte asset (file dropdown / import) instead of the
   *  card's linked scenario — 404 (no leak) if it isn't a scenario/texte asset of the same project. */
  @Get(':id/document')
  getDocument(@Req() req: AuthRequest, @Param('id') id: string, @Query('asset') asset?: string): Promise<EditorDocumentResponse> {
    return this.scenarios.getDocument(req.accountId, id, asset);
  }

  /** Persist the autosaved draft IN PLACE (materializes a scenario asset on the first save of a blank
   *  card). Never creates an AssetVersion. `?asset` edits that asset's draft in place (no new link). */
  @Patch(':id/document')
  autosave(@Req() req: AuthRequest, @Param('id') id: string, @Body() dto: AutosaveDocumentDto, @Query('asset') asset?: string): Promise<AutosaveDocumentResponse> {
    return this.scenarios.autosave(req.accountId, id, dto, asset);
  }

  /** "Enregistrer une nouvelle version": snapshot the current draft as a new CS-3 AssetVersion. The
   *  ONLY path that bumps the version. Page-scoped because the content originates in-app (no mediaId). */
  @Post(':id/document/versions')
  snapshotVersion(@Req() req: AuthRequest, @Param('id') id: string, @Body() dto: SnapshotVersionDto, @Query('asset') asset?: string): Promise<AssetItem> {
    return this.scenarios.snapshotVersion(req.accountId, id, dto, asset);
  }

  /** Add a per-case comment (right sidebar). */
  @Post(':id/cases/:caseNo/comments')
  addComment(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Param('caseNo', ParseIntPipe) caseNo: number,
    @Body() dto: CreateCaseCommentDto,
    @Query('asset') asset?: string,
  ): Promise<CaseCommentDto> {
    return this.scenarios.addComment(req.accountId, id, caseNo, dto, asset);
  }

  /** CS-15 — author-only delete of a scenario comment (403 for anyone else; 404 if it isn't on this
   *  page's document). Broadcasts `comment:deleted` so connected peers drop it live. */
  @Delete(':id/document/comments/:commentId')
  deleteComment(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Param('commentId') commentId: string,
    @Query('asset') asset?: string,
  ): Promise<DeleteCaseCommentResponse> {
    return this.scenarios.deleteComment(req.accountId, id, commentId, asset);
  }

  /** "Partager": returns the editor URL (thin — every project member can already edit). */
  @Post(':id/share')
  share(@Req() req: AuthRequest, @Param('id') id: string): Promise<SharePageResponse> {
    return this.scenarios.share(req.accountId, id);
  }
}

/** Studio 2B — the chapter's continuous scenario, rooted at /chapters (same document store, same gates:
 *  member to read and comment, « Écriture » to save or version; non-member/unknown → 404). */
@Controller('chapters')
@UseGuards(SessionGuard)
export class ChapterScenarioController {
  constructor(private readonly scenarios: ScenarioDocumentsService) {}

  /** The chapter scenario + its document; created on first open by a member holding « Écriture ». */
  @Get(':id/scenario')
  get(@Req() req: AuthRequest, @Param('id') id: string): Promise<ChapterScenarioResponse> {
    return this.scenarios.getChapterScenario(req.accountId, id);
  }

  @Patch(':id/scenario')
  autosave(@Req() req: AuthRequest, @Param('id') id: string, @Body() dto: AutosaveDocumentDto): Promise<AutosaveDocumentResponse> {
    return this.scenarios.autosaveChapter(req.accountId, id, dto);
  }

  @Post(':id/scenario/versions')
  snapshotVersion(@Req() req: AuthRequest, @Param('id') id: string, @Body() dto: SnapshotVersionDto): Promise<AssetItem> {
    return this.scenarios.snapshotChapter(req.accountId, id, dto);
  }

  /** Studio 1B « Découper depuis le scénario du chapitre »: the proposal (member read), then the cut. */
  @Get(':id/scenario/decoupage')
  proposeDecoupage(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string): Promise<DecoupageProposal> {
    return this.scenarios.proposeDecoupage(req.accountId, id);
  }

  @Post(':id/scenario/decoupage')
  @HttpCode(200) // a repeat with the same key returns the first result
  applyDecoupage(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ApplyDecoupageDto): Promise<DecoupageResult> {
    return this.scenarios.applyDecoupage(req.accountId, id, dto);
  }

  @Get(':id/scenario/versions/:version')
  version(@Req() req: AuthRequest, @Param('id') id: string, @Param('version', ParseIntPipe) version: number): Promise<ScenarioVersionHtmlResponse> {
    return this.scenarios.chapterVersionHtml(req.accountId, id, version);
  }

  @Post(':id/scenario/cases/:caseNo/comments')
  addComment(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Param('caseNo', ParseIntPipe) caseNo: number,
    @Body() dto: CreateCaseCommentDto,
  ): Promise<CaseCommentDto> {
    return this.scenarios.addChapterComment(req.accountId, id, caseNo, dto);
  }

  @Delete(':id/scenario/comments/:commentId')
  deleteComment(@Req() req: AuthRequest, @Param('id') id: string, @Param('commentId') commentId: string): Promise<DeleteCaseCommentResponse> {
    return this.scenarios.deleteChapterComment(req.accountId, id, commentId);
  }
}
