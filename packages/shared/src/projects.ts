// CS-1 seam — minimal project contract so MC-3's invite picker + ownership validation work.
// CS-1 extends this (never renames): adds creation, workspace, collaborators.
// CS-12 extends it further (never renames) for the "Mes projets" dashboard listing.

import type { CreatorRole } from './onboarding.js';
import type { CatalogAudienceRating } from './catalog.js';
import type { RevenueSplitEntry, SoutienGoalInput, SoutienTier } from './collections.js';
import type { AssetType } from './assets.js';
import type { CorrectionType } from './corrections.js';
import type { NovelChapterState } from './manuscript.js';

export interface ProjectSummary {
  id: string;
  title: string;
  /** Server-composed meta line, e.g. "Manga, Seinen, en cours". */
  meta: string;
  /** Cover image URL; null -> FE halftone placeholder. */
  cover: string | null;
  /** Project slug → builds the workspace route /projet/{slug}. Optional: the invite picker doesn't
   *  need it; an accepted MC-3 invitation carries it so "Ouvrir" links to the project kanban. */
  slug?: string | null;
}

// ── CS-12 · "Mes projets" dashboard ─────────────────────────────────────────

export const PROJECTS_PAGE_SIZE = 20;
export const PROJECTS_SEARCH_MAX = 100;

export const PROJECT_STATUS_FILTERS = ['tous', 'en-cours', 'en-pause', 'publies'] as const;
export type ProjectStatusFilter = (typeof PROJECT_STATUS_FILTERS)[number];

// 'studio' = Studio 3A « Ce que tu produis »: projects + collections, no standalone illustrations.
export const PROJECT_TYPE_FILTERS = ['tous', 'manga', 'histoire', 'illustrations', 'collections', 'collaborations', 'studio'] as const;
export type ProjectTypeFilter = (typeof PROJECT_TYPE_FILTERS)[number];

/** Studio 3A « Trier : activité ▾ » — activité = latest card change, else creation. */
export const PROJECT_SORTS = ['activite', 'titre', 'creation'] as const;
export type ProjectSort = (typeof PROJECT_SORTS)[number];

export interface ProjectMemberRef {
  id: string;
  name: string; // Account displayName
  role: CreatorRole | null; // profile.creatorRoles[0] ?? null → FE icon (PenNibIcon/BrushIcon)
  self: boolean; // true for the caller's own row
}

/** CS-12 dashboard row. Extends ProjectSummary so MC-3/MC-4 picker callers keep working.
 *  `cover` satisfies the story's `coverImage` (kept name — non-breaking; null → halftone).
 *  The dashboard-only fields are OPTIONAL so the legacy `scope='projects'` picker path can keep
 *  returning bare ProjectSummary objects (single cheap query). They are ALWAYS present when the
 *  page calls with `scope='all'` — the FE dashboard can rely on them there. */
export interface MyProjectItem extends ProjectSummary {
  slug?: string | null; // Project.slug (nullable legacy) | Work.slug (collection → Voir /oeuvre/{slug})
  workSlug?: string | null; // project: the published œuvre's slug (→ /oeuvre/{workSlug}); null while unpublished
  type?: string; // badge verbatim: "Manga" | "Histoire" | "Illustration(s)"
  status?: string | null; // series only: "en cours" | "en révision" | "en pause" | "publié"; null for illustration/collection rows
  isOwner?: boolean; // caller owns the project (vs. member/collaborator) → FE gates owner-only actions
  members?: ProjectMemberRef[]; // owner first, then accepted invitees
  step?: string | null; // "encrage Ch.1" — CS-2/CS-5 write it later
  nextReleaseAt?: string | null; // ISO — CS-9 writes it later
  kind?: 'project' | 'collection' | 'illustration'; // collection → /collection/:id/gerer; illustration → /illustration/:id
  illustrationCount?: number | null; // collections only
  /** The Work's interaction counters (projects and collections; none on a lone illustration). `rating` is the public page's average out of 5, null until a first review. */
  stats?: { views: number; likes: number; favorites: number | null; rating: number | null; reviews: number };
  // ── Studio 3A « Ce que tu produis » (scope='all') ──
  pageCount?: number; // board cards across every chapter; collection = illustrationCount; illustration = 1
  validatedCount?: number; // cards at the terminal stage `valide` (collections/illustrations: = pageCount)
  heldByMe?: number; // « N chez toi »: non-validated cards whose holder (first assignee, studio D3) is the caller
  memberCount?: number; // owner ∪ WorkCreators
  currentChapter?: { number: number; title: string | null } | null; // the latest chapter (in production)
  publishedChapter?: number | null; // highest chapter number online (Work published + chapter published)
  readyToPublish?: boolean; // every card validated and the latest chapter not online yet
  online?: boolean; // publicly visible (project: some chapter online; collection/illustration: published)
  archivedAt?: string | null; // ISO; archived rows come back only with `archived: true`
  canManage?: boolean; // owner ∪ leader ∪ co-leader → Archiver / Restaurer
  deletedAt?: string | null; // CS-16: ISO; soft-deleted rows come back only with `deleted: true`
  purgeAt?: string | null; // CS-16: ISO, deletedAt + PROJECT_DELETION_GRACE_DAYS
  canWrite?: boolean; // « Écriture » → Renommer
}

/** CS-16: a deleted project waits this long (out of every list but its leaders' « Supprimés »), then the maintenance sweep purges it. No restore (owner, 2026-12-15). */
export const PROJECT_DELETION_GRACE_DAYS = 30;

/** DELETE /projects/:slug (CS-16). */
export interface DeleteProjectResponse {
  deletedAt: string | null;
  purgeAt: string | null;
}

/** DELETE /projects/:slug body (CS-16): the server re-checks what the dialog asked, so a forged or replayed DELETE fails. */
export interface DeleteProjectRequest {
  /** The project title, typed exactly. */
  title: string;
  /** « Je comprends que le lectorat n’aura plus accès à ces chapitres. »: required while a chapter is published or scheduled. */
  acknowledge?: boolean;
}

/** GET /projects/:slug/deletion (CS-16): what deleting now does, for the leader's confirm dialog. */
export interface ProjectDeletionPreview {
  /** Chapters published and scheduled: deleting takes them offline. */
  published: number;
  scheduled: number;
  /** Open calls: deleting closes them. */
  openCalls: number;
  /** The other people of the group: notified, they lose access. */
  members: number;
  /** Live supports to the work: they stop renewing (cancelled at the provider), the supporters are told. */
  supports: number;
  /** ISO: the purge date if deleted now. */
  purgeAt: string;
}

/** POST / DELETE /projects/:slug/archive (Studio 3A Archiver / Restaurer). */
export interface ArchiveProjectResponse {
  archivedAt: string | null;
}

export interface MyProjectsSummary {
  active: number; // status ∈ {en cours, en révision} (incl. collections)
  enRevision: number;
  nextReleaseAt: string | null; // min future release across all items, ISO
}

export interface MyProjectsQuery {
  scope?: 'projects' | 'all'; // default 'projects' = legacy picker behavior
  q?: string;
  status?: ProjectStatusFilter;
  type?: ProjectTypeFilter; // dashboard badge filter; composes (AND) with status + q
  page?: number; // 1-based, pageSize fixed PROJECTS_PAGE_SIZE
  sort?: ProjectSort; // default 'activite'
  archived?: boolean; // true → only archived projects (« Archivés »); default → only active rows
  deleted?: boolean; // CS-16: true → the projects the caller leads that are soft-deleted (« Supprimés »)
}

export interface MyProjectsResponse {
  items: MyProjectItem[]; // superset of the old ProjectSummary[] — additive
  total?: number; // present when scope='all'
  page?: number;
  pageSize?: number;
  summary?: MyProjectsSummary; // present when scope='all'
}

// ── CS-1 · "Nouveau projet" create wizard (POST /projects) ───────────────────
// Manga/Histoire wizard only — the Illustration(s) type routes to POST /illustrations (DR-5).

export const PROJECT_TYPES = ['manga', 'story'] as const;
export type ProjectType = (typeof PROJECT_TYPES)[number];

export const PROJECT_FORMATS = ['serie', 'oneshot'] as const;
export type ProjectFormat = (typeof PROJECT_FORMATS)[number];

export const PROJECT_VISIBILITIES = ['prive', 'invitation', 'public'] as const;
export type ProjectVisibility = (typeof PROJECT_VISIBILITIES)[number];

/** "Je recherche" per-role counters — >0 seeds an MC-4 "Appel à projets" call. */
export interface ProjectSeeking {
  scenariste?: number;
  dessinateur?: number;
}

/**
 * CS-1 create request. Everything beyond `type`/`title` is optional so "Configurer plus tard"
 * creates immediately with whatever step 2 holds. Œuvre-level fields (synopsis, hashtags, genre,
 * themes, audienceRating, format, cover) seed the project's Work/œuvre; workspace/collab fields
 * (visibility, invites, seeking) stay on the Project. Soutien (tiers/allowDonations/goals/
 * revenueSplit) is stored raw on the Work per the DR-12 precedent (MR-1/MR-2/CS-10 normalize later).
 */
export interface CreateProjectRequest {
  type: ProjectType;
  title: string;
  cover?: { mediaId: string }; // F-10 cover media (kind 'cover', ready) → Work.coverImage / Project.cover
  synopsis?: string;
  hashtags?: string[]; // F-22 freetext chips, normalized server-side
  format?: ProjectFormat; // default 'serie'
  contestId?: string; // open contest only → linked on the Work
  genre?: string; // F-20 vocabulary id (single)
  themes?: string[]; // F-20 vocabulary ids (multi)
  audienceRating?: CatalogAudienceRating; // default 'Tous publics'
  visibility?: ProjectVisibility; // default 'prive'
  invites?: string[]; // accountIds → MC-3 invitations
  seeking?: ProjectSeeking; // >0 → MC-4 call seed
  tiers?: SoutienTier[];
  allowDonations?: boolean;
  goals?: SoutienGoalInput[];
  revenueSplit?: RevenueSplitEntry[]; // Σ pct === 100 when non-empty; accountIds ⊆ owner+invites
}

export interface CreateProjectResponse {
  id: string;
  slug: string; // shared by /projet/{slug} and /oeuvre/{slug}
  workId: string;
  title: string;
}

// ── CS-2 · project workspace "Espace projet" ────────────────────────────────
// The kanban's 6 production columns (script → validated art). Stage values are
// constrained to exactly this set server-side.
export const PAGE_STAGES = ['scenario', 'nemu', 'corrections', 'propre', 'encrage', 'valide'] as const;
export type PageStage = (typeof PAGE_STAGES)[number];

/** File-type tag chips on a board card. */
export const PAGE_FILE_TAGS = ['scenario', 'ref', 'nemu', 'double'] as const;
export type PageFileTag = (typeof PAGE_FILE_TAGS)[number];

/** Studio rework 1B « Type de page » — the kinds that had no home. A double page stays the `double`
 *  file tag and the chapter cover stays `Chapter.hasCover`. */
export const PAGE_KINDS = ['simple', 'pleine', 'intercalaire'] as const;
export type PageKind = (typeof PAGE_KINDS)[number];

// ── CS-2 card-modal extension: fixed on-brand label palette ──────────────────
// User-created project labels pick a colour from THIS set only; the server rejects
// any other value (400 «Couleur invalide»).
export const LABEL_COLORS = [
  '#e8261c', // rouge (accent)
  '#e07a1f', // orange
  '#d9a521', // ocre
  '#7a8c3c', // olive
  '#2e7d5b', // vert
  '#2c6e8a', // canard
  '#3f5aa8', // bleu
  '#7d4fa0', // violet
  '#b0486e', // rose
] as const;
export type LabelColor = (typeof LABEL_COLORS)[number];
/** FE swatch aria-labels, keyed by hex. */
export const LABEL_COLOR_NAMES: Record<LabelColor, string> = {
  '#e8261c': 'rouge',
  '#e07a1f': 'orange',
  '#d9a521': 'ocre',
  '#7a8c3c': 'olive',
  '#2e7d5b': 'vert',
  '#2c6e8a': 'canard',
  '#3f5aa8': 'bleu',
  '#7d4fa0': 'violet',
  '#b0486e': 'rose',
};

export interface ProjectLabelItem {
  id: string;
  name: string;
  color: string;
}
export interface CreateLabelRequest {
  name: string;
  color: string;
} // POST /projects/:slug/labels
export interface UpdateLabelRequest {
  name?: string;
  color?: string;
} // PATCH /labels/:id

export interface PageAssigneeRef {
  accountId: string;
  displayName: string;
  avatar: string | null;
}
export interface PageChecklistItemDto {
  id: string;
  text: string;
  done: boolean;
  order: number;
}
export interface PageCommentItem {
  id: string;
  authorId: string; // FE compares with session account id for Modifier/Supprimer
  authorName: string;
  authorAvatar: string | null;
  body: string;
  createdAt: string; // ISO
  editedAt: string | null; // set → FE shows "modifié"
}

/** A linked CS-3 file (Asset) resolved onto a board card, for the card's per-type FICHIERS sections,
 *  per-file chips, and the derived "⎘ vN" badge (max version). Derived server-side from the
 *  `AssetPageLink` join (2026-07-14) — the FE never derives the rollup from a stored counter. */
export interface PageLinkedFileRef {
  assetId: string;
  type: AssetType;
  /** Studio rework 5A — encrage | nemu | lettrage | annotations | scenario | references | ressource |
   *  couverture; null on files imported before the rework (fall back to `type`). */
  kind?: string | null;
  filename: string;
  version: number; // = Asset.currentVersion
}

/** A kanban board card (CS-2 `Page`) — NOT the reader `Planche`. */
export interface WorkspacePage {
  id: string;
  /** R2-1d — never null: every card belongs to a chapter (DB-enforced). */
  chapterId: string;
  title: string;
  stage: PageStage;
  /** Studio rework 1B — simple | pleine | intercalaire (double = `fileTags`, cover = chapter). */
  kind: PageKind;
  /** R8-1 — the card's slot within its chapter (dense 0..n-1). The modal's PLACEMENT field reads it;
   *  displayed page numbers come from `chapterPageNumbers`, never from this raw value. */
  position: number;
  fileTags: PageFileTag[];
  linkedFileIds: string[]; // server-maintained denorm (CS-3 link logic); kept for compat
  linkedFiles: PageLinkedFileRef[]; // CS-3 assets linked to this card (badge/chips/sections)
  // CS-2 card-modal extension (server always computes these — additive for consumers):
  dueDate: string | null; // 'YYYY-MM-DD'
  labels: ProjectLabelItem[];
  assignees: PageAssigneeRef[];
  checklistDone: number;
  checklistTotal: number;
  commentCount: number;
  /** CS-26 — open corrections filed against the CURRENT version of their asset: the exact number that
   *  blocks entry into VALIDÉ. Superseded-version corrections are excluded, so 0 means "move allowed". */
  openCorrectionCount: number;
  /** Feedback 2026-09-01 — WHICH file types those open corrections target (same against-current
   *  filter as the count), so the card face / modal can say « dessin » / « scénario ». */
  openCorrectionTypes: CorrectionType[];
  /** CS-10 D-1: the account that created the card. `null` on cards predating the column (and after
   *  the author's account is deleted) → only leadership may delete them. The FE mirrors that rule. */
  createdById: string | null;
  /** CS-20 — the scenario version this card was handed off against. `null` = no pin (older cards,
   *  no linked scenario asset, or the pinned asset was deleted). */
  handoff: PageHandoff | null;
  /** CS-20 D-5 — the linked scenario doc has edits newer than its head version, so moving the card
   *  out of Scénario would pin a version that does not contain them (drives the handoff offer). */
  scenarioUnsaved: boolean;
  /** Chemin de fer — the planche's most advanced drawing (lettrage › encrage › nemu › a pre-rework
   *  page › dessin) as its F-10 derivatives for a plain <img> srcset: `thumb` 320w, `web` 1280w, CDN
   *  URLs for public media, short-lived signed URLs for private. Set by the workspace read only, and
   *  only for members; null (or absent) → the tile's empty state (hatch, flat at Scénario). */
  art?: PlancheArt | null;
}

export interface PlancheArt {
  thumb: string;
  /** null when the media has no `web` derivative: the srcset then offers the thumb only, never the original. */
  web: string | null;
}

/** CS-20 — the scenario handoff pin carried by a board card. `stale` is derived SERVER-side (one
 *  batched read of the pinned asset's head), never recomputed per card by the board. */
export interface PageHandoff {
  assetId: string;
  version: number; // the pinned scenario version
  headVersion: number; // the asset's currentVersion right now
  stale: boolean; // version < headVersion
}

export interface WorkspaceMember {
  accountId: string;
  displayName: string;
  avatar: string | null;
  roles: string[]; // member's active profile creatorRoles (scenariste/dessinateur) → one icon each
  /** Studio 5C « Crédits affichés » — the credit on THIS work (`WorkCreator.role`), not the profile's. */
  role?: string;
}

export interface WorkspaceChapter {
  id: string;
  number: number;
  title: string | null;
  status: string;
  plancheCount: number;
  /** CS-7 — « planches prévues ». R3-2: NOT NULL, defaults to 20. */
  targetPages: number;
  /** CS-7 — done ÷ targetPages, clamped to 100. R3-2: never null, so every chip draws its bar. The
   *  board RECOMPUTES this locally from its own `pages` (R3-3) — this is the initial/SSR value. */
  progressPct: number;
  // ── Studio 5E « La fiche du chapitre » (the server always sends these; optional for old fixtures) ──
  resume?: string | null;
  coverImage?: string | null; // chapter cover URL; null → « MANQUANTE », blocks publishing
  warnings?: string[]; // chapter-only CONTENT_WARNINGS, ADDED to the work's
  tags?: string[]; // « Étiquettes du chapitre »
  endNote?: string | null; // « Mot de fin »
  publishAt?: string; // ISO — « Sortie annoncée »
  /** CS-6 — does the chapter open on a cover (its first page, alone in the reader). Studio 1E toggles it. */
  hasCover?: boolean;
  // ── Studio 5F « Publier » — release options + the reader pages already online ──
  premium?: boolean;
  allowComments?: boolean;
  allowOffline?: boolean;
  readingVersion?: boolean;
  readerPageCount?: number; // reader `Planche` rows (« Dernière publication · N planches »)
  /** PUB-1: the real go-live of the current publication (the 24 h unpublish lock), null when not online. */
  onlineAt?: string | null;
  /** PUB-1: the first go-live, kept after an unpublish (such a chapter is never deleted). */
  firstPublishedAt?: string | null;
  /** Studio 6A/6B — a novel's chapter state (stage, la main, signes); null on manga projects. */
  manuscript?: NovelChapterState | null;
}

/** GET /projects/{slug} — the full workspace payload the FE binds to. */
export interface ProjectWorkspaceResponse {
  id: string;
  slug: string;
  workSlug: string;
  /** The œuvre's id: Infos « Avis du lectorat » reads GET /works/:workId/reviews. Optional for old fixtures. */
  workId?: string;
  title: string;
  synopsis: string;
  hashtags: string[];
  collabOpen: boolean;
  visibility: ProjectVisibility;
  cover: string | null; // resolved URL; null → FE halftone placeholder
  members: WorkspaceMember[]; // the CURRENT team (assignees, presence, « Qui fait quoi »)
  /** Studio 5C « Crédits affichés » — every creator ever credited on the work, retired ones included:
   *  leaving the group never removes a credit (droit de paternité, CLAUDE.md). Optional for old fixtures. */
  credits?: WorkspaceMember[];
  chapters: WorkspaceChapter[];
  pages: WorkspacePage[];
  labels: ProjectLabelItem[]; // CS-2: the project's label palette (filter row + modal picker)
  /** `canWrite` = the viewer holds CS-10 « Écriture » (owner/leader/co-leader always do).
   *  `canManage` = leader ∪ co-leader ∪ owner — the leadership half of the card-delete rule. */
  viewer: {
    isMember: boolean;
    isOwner: boolean;
    canWrite: boolean;
    canManage: boolean;
    isLeader?: boolean /* CS-16: owner or leader (not co-leader) → « Supprimer le projet » */;
    /** CS-19 — the viewer holds « Fusion »: integrates / rejects proposed versions, picks the active one. */
    canMerge?: boolean;
  };
  // ── Studio 5C « La fiche publique » (the server always sends these; optional for old fixtures) ──
  altTitle?: string | null;
  rhythm?: string | null; // a PROJECT_RHYTHMS label
  warnings?: string[]; // CONTENT_WARNINGS subset
  genre?: string; // Work.genre (fr label)
  complete?: boolean; // CS-14: Work.complete (true = Terminé)
  format?: string; // Work.format (CATALOG_FORMATS) — the INFOS STATUT control is series-only
  audienceRating?: string; // Work.audienceRating (CATALOG_AUDIENCE_RATINGS)
  language?: string; // Work.language (CATALOG_LANGUAGES)
  readCount?: number; // « Lectures »
  favoriteCount?: number; // « Abonnés » — the work page's « Suivre » count
  /** Studio 6A/6B — a novel (« Histoire (illustrée) » / Roman): the unit of work is the chapter. */
  novel?: boolean;
  /** « 18 520 signes sur 200 000 visés » — the manuscript's target (`Project.targetChars`), null = none. */
  targetChars?: number | null;
  /** CS-11: current members who have not accepted the rights & licence in force (0 = publishing is not held). */
  rightsPending?: number;
}

/** Studio 5C « Résumé » cap (N / 600 caractères). */
export const PROJECT_SYNOPSIS_MAX = 600;
/** Studio 5C « Rythme annoncé » — closed list, stored as the label. */
export const PROJECT_RHYTHMS = [
  'Un chapitre par semaine',
  'Un chapitre toutes les deux semaines',
  'Un chapitre par mois',
  'Irrégulier',
] as const;
/** Days (or one month) between two releases, by rhythm label. « Irrégulier » has no slot. */
const RHYTHM_STEP: Record<string, { days?: number; months?: number }> = {
  'Un chapitre par semaine': { days: 7 },
  'Un chapitre toutes les deux semaines': { days: 14 },
  'Un chapitre par mois': { months: 1 },
};

/** CS-9: the next release slot after `from` for a project's announced rhythm; null for « Irrégulier » or none. */
export function nextReleaseSlot(from: Date, rhythm: string | null | undefined): Date | null {
  const step = rhythm ? RHYTHM_STEP[rhythm] : undefined;
  if (!step) return null;
  const d = new Date(from);
  if (step.days) d.setDate(d.getDate() + step.days);
  if (step.months) d.setMonth(d.getMonth() + step.months);
  return d;
}
/** Studio 5C/5E « Avertissements de contenu » — closed vocabulary; a chapter can only ADD to the work's. */
export const CONTENT_WARNINGS = ['Violence', 'Sexualité', 'Addictions', 'Automutilation', 'Noyade', 'Langage cru'] as const;

/** PATCH /projects/{slug} — debounced field-level auto-save sends deltas (all optional). */
export interface UpdateProjectInfoRequest {
  title?: string;
  synopsis?: string;
  hashtags?: string[];
  collabOpen?: boolean;
  complete?: boolean; // CS-14: true = Terminé; rejected on Illustration(s), forced true on a published one-shot
  cover?: { mediaId: string } | null; // F-10 media reference — never bytes; null clears the cover
  // Studio 5C
  altTitle?: string | null;
  rhythm?: string | null;
  warnings?: string[];
  genre?: string; // F-20 vocabulary id → written to Work.genre + Project.genre as its fr label
  audienceRating?: string;
  language?: string;
  visibility?: ProjectVisibility; // leadership only (owner / leader / co-leader)
}

export interface UpdateProjectInfoResponse {
  title: string;
  synopsis: string;
  hashtags: string[];
  collabOpen: boolean;
  complete: boolean;
  cover: string | null;
  altTitle: string | null;
  rhythm: string | null;
  warnings: string[];
  genre: string;
  audienceRating: string;
  language: string;
  visibility: ProjectVisibility;
}

export interface CreatePageRequest {
  /** R2-1: required — a card always belongs to a chapter (400 otherwise). */
  chapterId: string;
  title?: string;
  stage?: PageStage;
}

export interface UpdatePageRequest {
  title?: string;
  /** R2-5 — move the card to another chapter of the SAME project. Never null (R2-1d). */
  chapterId?: string;
  /**
   * R8-1 — the card's PLACEMENT: a 1-based slot within its chapter. The server splices the card in
   * and renumbers every sibling densely, so this is the one write path for both the strip's drag and
   * the modal's « PLACEMENT » field. Out-of-range values clamp. Sent with `chapterId` = place it in
   * the destination chapter; omitted on a chapter move = append there.
   */
  position?: number;
  fileTags?: PageFileTag[];
  /** Studio rework 1B « Type de page ». */
  kind?: PageKind;
  // NOTE: linkedFileIds is NOT writable here — link state is owned by CS-3's POST /assets/:id/link.
  // CS-2 card-modal extension (all optional; null clears where nullable):
  description?: string | null;
  dueDate?: string | null; // 'YYYY-MM-DD'
  labelIds?: string[]; // full replacement set
  assigneeIds?: string[]; // full replacement set — server diffs + notifies
}

export interface UpdatePageStageRequest {
  stage: PageStage;
}

// ── Studio 2C « Relais » — the journal of who handed which planche to whom ──
/** handoff = passer la main · take = prendre / reprendre · release = laisser sans main · stage = changer
 *  d'étape · freeze = figer le scénario · return = renvoyer en corrections · nudge = relancer. */
export type RelayKind = 'handoff' | 'take' | 'release' | 'stage' | 'freeze' | 'return' | 'nudge';
export const RELAY_PAGE_SIZE = 30;

export interface RelayEventItem {
  id: string;
  kind: RelayKind;
  pageId: string | null;
  chapterId: string | null;
  actorId: string | null; // null once the account is deleted
  actorName: string | null;
  toId: string | null;
  toName: string | null;
  stage: PageStage | null;
  note: string | null;
  createdAt: string; // ISO
}

/** GET /projects/:slug/relay?chapterId=&cursor= — newest first, RELAY_PAGE_SIZE per page. */
export interface RelayJournalResponse {
  events: RelayEventItem[];
  nextCursor: string | null;
  /** « DEPUIS » — pageId → ISO of that planche's latest handoff/take event. */
  heldSince: Record<string, string>;
}

/** GET /pages/:id — full card detail for the modal. */
export interface PageDetailResponse extends WorkspacePage {
  description: string | null;
  checklist: PageChecklistItemDto[]; // order asc
  comments: PageCommentItem[]; // createdAt asc
}

export interface CreateChecklistItemRequest {
  text: string;
} // POST /pages/:id/checklist
export interface UpdateChecklistItemRequest {
  text?: string;
  done?: boolean;
} // PATCH /checklist/:itemId
export interface CreatePageCommentRequest {
  body: string;
} // POST /pages/:id/comments
export interface UpdatePageCommentRequest {
  body: string;
} // PATCH /comments/:id
