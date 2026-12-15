// CS-7 — chapter management ("Espace projet" → Chapitres tab).
//
// The DB enum `ChapterStatus = draft | scheduled | published` is owned by the DR/PUB reader side;
// CS-7 never adds a parallel enum. The tab's vocabulary is a VIEW MODEL mapped from it:
// `published` → "✓ Publié", everything else → "En cours · N%".

import type { PageFileTag } from './projects.js';

export type ChapterStatusLabel = 'en_cours' | 'publie';

/**
 * R3-2 — every chapter has a planned length. 20 planches is the standard manga chapter and the
 * column default, so a chapter nobody planned by hand still shows a real percentage and a real bar.
 */
export const DEFAULT_TARGET_PAGES = 20;

/**
 * R3-3 — the ONE progress formula. Used by the API derivation *and* by the kanban board, which
 * recomputes it locally from the pages it already holds (so the chip's bar reacts to a stage change
 * or a move without a refetch). Both call this so the two can never drift.
 *
 * `done` = the chapter's linked cards at the terminal `PageStage`. Clamped to 100: a chapter may
 * overshoot its plan, and a 150 % bar is nonsense.
 */
export function chapterProgressPct(done: number, targetPages: number): number {
  if (targetPages <= 0) return 0;
  return Math.min(100, Math.round((100 * done) / targetPages));
}

/** One card's page span within its chapter — `label` is what the strip badge and the modal show. */
export interface ChapterPageNumber {
  from: number;
  to: number;
  /** `"4"` for a single page, `"4-5"` for a double. */
  label: string;
}

/**
 * R8-1 — the ONE page-numbering rule, in slot order. A « double » card IS a two-page spread, so it
 * OCCUPIES TWO page numbers and everything after it shifts. Shared so the Chapitres strip badge and
 * the card modal's PLACEMENT hint cannot drift (same reason as `chapterProgressPct`).
 *
 * The chapter's total page count is the last entry's `to` (0 for an empty chapter).
 */
export function chapterPageNumbers(pages: { fileTags: PageFileTag[] }[]): ChapterPageNumber[] {
  let next = 1;
  return pages.map((p) => {
    const from = next;
    const to = p.fileTags.includes('double') ? from + 1 : from;
    next = to + 1;
    return { from, to, label: from === to ? `${from}` : `${from}-${to}` };
  });
}

/**
 * R5-6 — the ONE chapter label. « Prologue » for chapter 0, « Ch. N » otherwise. Shared so the
 * board's chip row, the Fichiers card filter and the « Lier à une carte » rows cannot drift.
 */
export function chapterChipLabel(chapter: { number: number }): string {
  return chapter.number === 0 ? 'Prologue' : `Ch. ${chapter.number}`;
}

/**
 * One board card (CS-2 `Page`) linked to a chapter — feeds the chapter's thumbnail strip.
 *
 * R6-1a: this ref carries what a caller needs to DRAW the tile, not just name it. Three rounds asked
 * it for one more field each time (T-B7's chapterId, R5-4, now the image), so it holds the card's own
 * shape once and for all: its tags and its artwork.
 */
export interface ChapterPageRef {
  id: string;
  title: string;
  stage: string; // PageStage value
  /**
   * R6-1b — the linked `page` asset's thumbnail: the CDN URL for public media, a short-lived SIGNED
   * URL for private (F-10: bytes never come from the API). `null` when the card links no page asset
   * or the media has no `thumb` variant yet → the strip draws its halftone placeholder.
   */
  thumbnailUrl: string | null;
  /** The card's file-type tags. `double` = a two-page spread → the strip tile is 2× wide (R6-2). */
  fileTags: PageFileTag[];
  /** R8-1 — the card's slot within the chapter (dense 0..n-1). Page numbers derive via
   *  `chapterPageNumbers`; never render this raw. */
  position: number;
}

export interface ChapterDto {
  id: string;
  projectId: string;
  title: string | null;
  number: number;
  resume: string | null;
  status: ChapterStatusLabel;
  /**
   * 0..100, `chapterProgressPct(done, targetPages)` where `done` = linked cards at the terminal
   * PageStage. Derived, never stored. **R3-2: never null** — every chapter has a target.
   */
  progressPct: number;
  /** « PLANCHES PRÉVUES » — the chapter's planned length. R3-2: NOT NULL, defaults to 20. */
  targetPages: number;
  plancheCount: number; // derived — count of linked board cards
  likeCount: number; // denormalized; DR-9 owns the writes
  pages: ChapterPageRef[]; // R8-1 — slot order (`position` asc)
  /** CS-6 — does the chapter OPEN on a cover? Toggled from « Réorganiser les pages ». When true the
   *  first page IS the cover and the reader shows it alone; when false it is an ordinary page. */
  hasCover: boolean;
  // ── Studio 5E (the server always sends these; optional for old fixtures) ──
  coverImage?: string | null;
  warnings?: string[];
  tags?: string[];
  endNote?: string | null;
  publishAt?: string; // ISO
}

/**
 * CS-6 — the ONE cover rule: **whatever opens the chapter is its cover**, when the chapter has one
 * at all (user, 2026-08-01). Positional, so reordering IS re-designating — moving a page to the
 * first slot makes it the cover — and `hasCover` is the only stored part: a per-page designation
 * would be decoration any reorder overwrote (an earlier round shipped one and it was removed), and
 * a hand-picked cover IMAGE belongs to the PROJECT (`UpdateProjectInfoRequest.cover`).
 *
 * `null` means the chapter opens on an ordinary page. The reader reads the same flag to keep a
 * cover unpaired: a cover is a standalone recto, never half of a 2-page spread.
 *
 * Shared so the arrangement grid, the reader and (later) PUB-1's work page cannot drift — same
 * reason `chapterPageNumbers` and `chapterProgressPct` live here.
 */
export function effectiveCoverPageId(chapter: { hasCover: boolean; pages: { id: string }[] }): string | null {
  return chapter.hasCover ? (chapter.pages[0]?.id ?? null) : null;
}

/** GET /projects/{slug}/chapters */
export interface ChapterListResponse {
  chapters: ChapterDto[];
  canWrite: boolean;
}

/**
 * POST /projects/{slug}/chapters
 *
 * R2-2 — `number` and `title` are OPTIONAL so the Tableau "＋" chip can quick-create in one click.
 * Omitting `number` makes the server assign `max(number) + 1` inside the insert transaction (two
 * collaborators clicking at the same moment must not race into a 409); omitting `title` defaults it
 * to « Chapitre {n} ». The inline Chapitres form still sends both — a *blank* title is still a 400.
 */
export interface CreateChapterRequest {
  title?: string;
  number?: number;
  resume?: string;
  /** R3-2 — a positive integer; omitted means the default 20, never "no planned length". */
  targetPages?: number;
}

/**
 * CS-6 · PATCH /chapters/{id}/page-order — the chapter's COMPLETE page order, first slot first.
 *
 * A complete permutation, not a delta: the server refuses anything that is not exactly the chapter's
 * current card set (missing / duplicate / foreign id → 400), which is what keeps the slots dense and
 * stops a stale grid from silently dropping a page. Responds with the refreshed `ChapterDto`.
 */
export interface UpdateChapterPageOrderRequest {
  pageIds: string[];
}

/** PATCH /chapters/{id} */
export interface UpdateChapterRequest {
  title?: string;
  number?: number;
  resume?: string;
  /** CS-6 — « Couverture » toggle. Rides the existing chapter PATCH rather than a route of its own:
   *  it is one more chapter field, not a resource. */
  hasCover?: boolean;
  /** R3-2 — a positive integer. It can no longer be CLEARED: the column is NOT NULL. */
  targetPages?: number;
  // ── Studio 5E « La fiche du chapitre » ──
  /** F-10 media reference (kind `cover`) — never bytes; null clears the chapter cover. */
  coverImage?: { mediaId: string } | null;
  /** CONTENT_WARNINGS subset — the chapter-only ones; the work's always apply on top. */
  warnings?: string[];
  tags?: string[];
  endNote?: string | null;
  /** « Sortie annoncée », 'YYYY-MM-DD' (or a full ISO datetime, 5F « Quand »), not in the past. Refused on
   *  a published chapter (409). */
  publishAt?: string;
  // ── Studio 5F « Enregistrer le brouillon » — the release options, saved without publishing ──
  premium?: boolean; // « Accès »: true = soutiens seulement (DR-4 locks it for every reader today)
  allowComments?: boolean;
  allowOffline?: boolean;
  readingVersion?: boolean;
}

/** Studio 5E caps / thresholds. */
export const CHAPTER_RESUME_MAX = 400;
export const CHAPTER_END_NOTE_MAX = 600;

// ── Studio 5F « Publier » ─────────────────────────────────────────────────────────────────────────

/** « Résumé du chapitre » — the minimum length to publish (« 78 caractères sur 120 minimum »). */
export const CHAPTER_RESUME_MIN = 120;
/** PUB-1, redesign 5F: « Publier est irréversible pour les 24 premières heures » (from the real go-live). */
export const UNPUBLISH_LOCK_MS = 24 * 60 * 60 * 1000;

/** What blocks « Publier le chapitre ». `planches` = a planche is not validated (or there is none). */
/** `droits` (CS-11) is server-side: a current member has not accepted the rights & licence version in force. */
export type PublishBlocker = 'planches' | 'corrections' | 'couverture' | 'resume' | 'fichiers' | 'droits';

export interface PublishCheckPage {
  stage: string;
  openCorrectionCount: number;
  /** The planche has a file it can be published with (`plancheArt`). */
  hasArt: boolean;
}

/**
 * The « Avant de publier » checklist — ONE rule for the screen and the server gate (POST
 * /chapters/:id/publish re-runs it on the database, never trusting the client).
 */
export function chapterPublishBlockers(c: {
  pages: PublishCheckPage[];
  coverImage: string | null | undefined;
  resume: string | null | undefined;
}): PublishBlocker[] {
  const out: PublishBlocker[] = [];
  if (c.pages.length === 0 || c.pages.some((p) => p.stage !== 'valide')) out.push('planches');
  if (c.pages.some((p) => p.openCorrectionCount > 0)) out.push('corrections');
  if (!c.coverImage) out.push('couverture');
  if ((c.resume ?? '').trim().length < CHAPTER_RESUME_MIN) out.push('resume');
  if (c.pages.some((p) => !p.hasArt)) out.push('fichiers');
  return out;
}

/** « Marquer comme version de lecture » lifts ONLY the non-validated-planches blocker — never on an
 *  empty chapter, never over an open correction, a missing cover, résumé or file. */
export function canPublishChapter(blockers: PublishBlocker[], readingVersion: boolean, pageCount: number): boolean {
  if (blockers.length === 0) return true;
  return readingVersion && pageCount > 0 && blockers.every((b) => b === 'planches');
}

/** A reader displays web images only — a .psd / .clip / .tiff source is not a publishable planche. */
const PUBLISHABLE_IMAGE = /\.(png|jpe?g|webp)$/i;

/** The file a planche is published with: lettrage › encrage › a pre-rework (kind-less) page or dessin
 *  file, in a web image format (« Fichiers au bon format »). A nemu is a sketch, never published. */
export function plancheArt<T extends { kind?: string | null; type: string; filename: string }>(files: T[]): T | null {
  const rank = (f: T) =>
    !PUBLISHABLE_IMAGE.test(f.filename)
      ? -1
      : f.kind === 'lettrage'
        ? 0
        : f.kind === 'encrage'
          ? 1
          : !f.kind && f.type === 'page'
            ? 2
            : !f.kind && f.type === 'dessin'
              ? 3
              : -1;
  return files.filter((f) => rank(f) >= 0).sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/** POST /chapters/{id}/publish — leadership only (CS-10 « Publier un chapitre »). */
export interface PublishChapterRequest {
  /** ISO datetime. Omitted or not in the future → online now; future → scheduled (`status: scheduled`,
   *  released by the maintenance worker at that time). */
  publishAt?: string;
  premium: boolean;
  allowComments: boolean;
  allowOffline: boolean;
  readingVersion: boolean;
  /** « Prévenir les abonnés de l'œuvre » — a `release` notification to every follower when it goes live. */
  notifyFollowers: boolean;
  /** CS-9 « Rythme »: a PROJECT_RHYTHMS label, saved on the project. Required to schedule a series. */
  cadence?: string;
}

export interface PublishChapterResponse {
  status: 'published' | 'scheduled';
  publishAt: string; // ISO
  planches: number; // reader pages created
}
