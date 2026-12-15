// CS-3 — project assets (versioned files). Bytes live in F-10 Media; these are the FE/BE contracts.

export const ASSET_TYPES = ['dessin', 'texte', 'scenario', 'ref', 'page'] as const; // D1
export type AssetType = (typeof ASSET_TYPES)[number];

export const ASSET_SORTS = ['recent', 'name', 'size'] as const;
export type AssetSort = (typeof ASSET_SORTS)[number];

export const ASSETS_PAGE_SIZE = 24; // D13

/** Types whose assets may link to MANY cards (2026-07-14 rule); dessin/page stay single-card
 *  (re-link replaces). One source of truth shared by FE (add-vs-replace copy) and BE (cardinality). */
export const MULTI_LINK_ASSET_TYPES = ['scenario', 'texte', 'ref'] as const satisfies readonly AssetType[];

// ── Studio 5A « Importer des fichiers » — the redesign's file taxonomy (`Asset.kind`) ──────────────
// Finer than `type`, and it decides WHERE a file attaches: a « planche » kind is linked to one planche,
// a « chapitre » kind to the chapter (`Asset.chapterId`), « projet » to the whole project. `type` follows
// the kind (cardinality, editor, preview rules stay keyed on it). Null `kind` = a pre-rework file.
export const ASSET_KINDS = [
  'encrage',
  'nemu',
  'lettrage',
  'annotations',
  'scenario',
  'references',
  'ressource',
  'couverture',
] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];
export type AssetScope = 'planche' | 'chapitre' | 'projet';
export const ASSET_KIND_META: Record<AssetKind, { label: string; scope: AssetScope; type: AssetType }> = {
  encrage: { label: 'Encrage', scope: 'planche', type: 'dessin' },
  nemu: { label: 'Nemu', scope: 'planche', type: 'dessin' },
  lettrage: { label: 'Lettrage', scope: 'planche', type: 'dessin' },
  annotations: { label: 'Annotations', scope: 'planche', type: 'texte' },
  scenario: { label: 'Scénario', scope: 'chapitre', type: 'scenario' },
  references: { label: 'Références', scope: 'chapitre', type: 'ref' },
  ressource: { label: 'Ressource', scope: 'projet', type: 'ref' },
  couverture: { label: 'Couverture', scope: 'chapitre', type: 'dessin' },
};

/** « Espace du projet » — the storage quota the Fichiers card measures against. Shown, not enforced. */
export const PROJECT_STORAGE_QUOTA_BYTES = 5 * 1024 ** 3; // 5 Go

/** « Format imposé pour les types planche » — B5 manga, single 1400 × 1900, double 2800 × 1900. */
export const PLANCHE_FORMATS = { single: { width: 1400, height: 1900 }, double: { width: 2800, height: 1900 } } as const;

/** True when width/height has a planche's aspect ratio (single or double page).
 *  ponytail: ±2.5 % so the « 3:4 » / « 3:2 » the copy names both pass; tighten if editors want pixels. */
export function isPlancheFormat(width: number, height: number): boolean {
  const r = width / height;
  return Object.values(PLANCHE_FORMATS).some((f) => Math.abs(r / (f.width / f.height) - 1) <= 0.025);
}

export interface AssetItem {
  id: string;
  type: AssetType;
  filename: string;
  currentVersion: number; // grid badge "v{n}"
  size: number; // bytes, current version — FE formats "2,4 Mo"
  thumbnailUrl: string | null; // resolved server-side (signed/public); null → FE placeholder tile
  previewable: boolean; // false only for psd (and unknown)
  linkedPages: { id: string; title: string }[]; // 2026-07-14 multi-card link; order = link createdAt asc; [] when unlinked
  updatedAt: string; // ISO
  // ── Studio 5A (the server always sends these; optional for older fixtures) ──
  kind?: AssetKind | null;
  chapterId?: string | null;
  /** Open corrections filed against the CURRENT version (« 3 NOTES »). */
  openNoteCount?: number;
  /** A planche was handed off against the current version (CS-20 pin) — « FIGÉ ». */
  frozen?: boolean;
  /** Who uploaded the current version (« Déposé par »). List only. */
  uploadedBy?: string | null;
  /** CS-19 — versions proposed by members without « Fusion », waiting to be integrated or rejected. */
  pendingCount?: number;
  /** CS-19 — set only on the answer to a version-creating call whose version landed as a PROPOSAL
   *  (the head did not move): « Version proposée : en attente de validation ». */
  proposedVersion?: number;
  /** CS-19 Q3 (owner decision 2026-12-15) — planches this file was linked to by a member without « Fusion »:
   *  PROPOSED links (the planche does not use the file yet) a Fusion holder integrates or rejects. Oldest first. */
  proposedLinks?: AssetLinkProposalItem[];
}

export interface AssetLinkProposalItem {
  pageId: string;
  title: string; // the planche's title
  authorId: string; // who proposed it (may withdraw it)
  authorName: string;
  createdAt: string; // ISO
}
// POST /assets/:id/links/:pageId/integrate → AssetItem (« Fusion »; 404 nothing proposed; no-op when already linked)
// POST /assets/:id/links/:pageId/reject → AssetItem (« Fusion » or the proposer; 404 nothing proposed; 409 just went)

export interface AssetListQuery {
  type?: AssetType;
  pageId?: string;
  q?: string; // filename, case-insensitive substring, AND-composed
  sort?: AssetSort; // default 'recent'
  page?: number; // 1-based
  /** Studio 5A: the chapter's files — its own, its planches', and the project-wide ones. */
  chapterId?: string;
  kind?: AssetKind;
}

/** Studio 5A « Versions précédentes » — one non-current version of a file. */
export interface AssetHistoryItem {
  assetId: string;
  filename: string;
  type: AssetType;
  kind: AssetKind | null;
  version: number;
  mediaId: string;
  size: number;
  authorName: string;
  createdAt: string; // ISO
  thumbnailUrl: string | null;
  linkedPages: { id: string; title: string }[];
}
export interface AssetHistoryResponse {
  items: AssetHistoryItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
} // GET /projects/:slug/assets/history?chapterId=&kind=&page=

/** Studio 5A « Espace du projet » — bytes per kind (pre-rework files keyed by their `type`). */
export interface AssetUsageResponse {
  usedBytes: number;
  quotaBytes: number;
  byKind: Record<string, number>;
} // GET /projects/:slug/assets/usage

export interface AssetListResponse {
  items: AssetItem[];
  total: number;
  page: number;
  pageSize: number; // = ASSETS_PAGE_SIZE
  totalPages: number;
}

export interface CreateAssetRequest {
  mediaId: string;
  filename: string;
  note?: string;
  type?: AssetType; // optional user-declared type; absent → server derives (D-H)
  /** Studio 5A: the kind decides the destination — planche kinds need `pageId`, chapter kinds `chapterId`. */
  kind?: AssetKind;
  chapterId?: string;
  pageId?: string;
  /** « Prévenir le groupe » — notify the other members. */
  notifyGroup?: boolean;
} // POST /projects/:slug/assets
export interface CreateAssetFromUrlRequest {
  url: string;
  filename?: string;
  type?: AssetType; // optional user-declared type (D-H)
  /** Studio 5A « Depuis un lien »: same destination rule as an upload (kind → planche / chapter / project). */
  kind?: AssetKind;
  chapterId?: string;
  pageId?: string;
  notifyGroup?: boolean;
} // POST /projects/:slug/assets/from-url
export interface AddAssetVersionRequest {
  mediaId: string;
  note?: string;
  notifyGroup?: boolean; // Studio 5A « Prévenir le groupe »
} // POST /projects/:slug/assets/:id/versions
export interface LinkAssetRequest {
  pageId: string;
  type?: AssetType; // section-scoped re-type on link (D-I); absent → keep current type
} // POST /assets/:id/link (add for shared types / replace for single) → AssetItem
// DELETE /assets/:id/link?pageId=<pageId> → AssetItem (per-card unlink; 400 if pageId missing; idempotent)
// DELETE /assets/:id → 204 (removes asset + ALL its links + versions + blobs)

export interface AssetVersionItem {
  version: number;
  mediaId: string;
  size: number;
  note: string | null;
  authorId: string;
  authorName: string;
  createdAt: string; // ISO
  thumbnailUrl: string | null;
  active: boolean; // true iff version === asset.currentVersion — the version everything downstream shows
  /** CS-19 — `proposee` waits for a « Fusion » holder; the head is always an `integree` version. */
  status: AssetVersionStatus;
}

/** CS-19 « Fusion des versions » — a version's state on the linear chain (no branching). */
export const ASSET_VERSION_STATUSES = ['proposee', 'integree'] as const;
export type AssetVersionStatus = (typeof ASSET_VERSION_STATUSES)[number];

export interface SetActiveVersionRequest {
  version: number; // an existing INTEGRATED version number on the asset
} // POST /assets/:id/active-version → AssetItem — repoints Asset.currentVersion/mediaId/size (no new version). CS-19: « Fusion »-gated.
// CS-19: POST /assets/:id/versions/:version/integrate → AssetItem (« Fusion »; idempotent on an integrated version)
// CS-19: POST /assets/:id/versions/:version/reject → AssetItem (« Fusion » or the proposer; 409 on an integrated version)

export type AssetPreviewMode = 'image' | 'pdf' | 'text' | 'html' | 'processing' | 'unavailable';
export interface AssetPreviewResponse {
  mode: AssetPreviewMode;
  url?: string; // image | pdf (short-lived signed)
  text?: string; // txt (≤ 500 KB)
  html?: string; // docx derivative (sanitized server-side)
  downloadUrl: string; // always present — "Télécharger"
  filename: string;
  version: number;
}

export interface DocxPreviewJob {
  mediaId: string;
} // F-8 'image-processing' queue, job 'docx-preview'
