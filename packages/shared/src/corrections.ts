// CS-5 — Review & corrections. Shared contract between apps/api and apps/web.
// One unified `Correction` entity with a polymorphic anchor (scenario text-range | dessin region).
import type { AssetKind } from './assets.js';

export type CorrectionType = 'scenario' | 'dessin';
export type CorrectionStatus = 'a_corriger' | 'en_cours' | 'corrige';

export const CORRECTION_STATUSES: readonly CorrectionStatus[] = ['a_corriger', 'en_cours', 'corrige'];

export const CORRECTION_STATUS_LABELS: Record<CorrectionStatus, string> = {
  a_corriger: 'À corriger',
  en_cours: 'En cours',
  corrige: 'Corrigé',
};

/** scenario anchor — the CS-4 comment text-anchor (ProseMirror positions + durable quote). */
export interface ScenarioAnchor {
  documentId: string;
  from: number;
  to: number;
  quote: string;
  // CS-22 — base64 Yjs relative positions for the same range, carried onto the backing ScenarioComment
  // so a correction highlight survives a reload too. Optional (pre-CS-22 clients omit them).
  relFrom?: string;
  relTo?: string;
}

/** dessin region — normalized 0–1 so it survives image scaling. */
export interface DessinRegion {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface DessinAnchor {
  region: DessinRegion;
}

export interface CorrectionDto {
  id: string;
  pageId: string;
  assetId: string;
  type: CorrectionType;
  anchor: ScenarioAnchor | DessinAnchor; // discriminate on `type`
  caseRef: string | null;
  description: string;
  status: CorrectionStatus;
  authorId: string;
  authorName: string;
  assigneeId: string | null;
  filedAgainstVersion: number;
  resolvedInVersion: number | null;
  // CS-24 — who actually pressed « Corrigé » (neither authorId, the filer, nor assigneeId records it)
  // and when the filer acknowledged it. Both null on a correction that was never resolved/verified.
  resolvedById: string | null;
  resolvedByName: string | null;
  verifiedAt: string | null; // ISO
  createdAt: string; // ISO
  /** CS-19 — CS-5's « addressed » (resolvedInVersion > filedAgainstVersion) AND that version is integrated: a
   *  fix still waiting for « Fusion », or rejected, addresses nothing. Optional for older fixtures. */
  addressed?: boolean;
    /** Studio 1D « Répondre »: the thread under the correction, its LATEST CORRECTION_REPLIES_SHOWN shown
   *  oldest first. Optional for older fixtures. */
  replies?: CorrectionReplyDto[];
  /** Studio 1D — every reply the viewer may read; more than `replies.length` → « Voir les réponses
   *  précédentes » pages the older ones (GET /corrections/:id/replies?cursor=). */
  replyCount?: number;
}

/** GET /corrections/:id/replies?cursor= — a page of older replies, oldest first; `nextCursor` = the
 *  oldest reply of this page when older ones remain, else null. */
export interface CorrectionRepliesResponse {
  items: CorrectionReplyDto[];
  nextCursor: string | null;
}

export interface CorrectionReplyDto {
  id: string;
  authorId: string;
  authorName: string;
  authorAvatar: string | null;
  text: string;
  createdAt: string; // ISO
}

/** POST /corrections/:id/replies — member-written. */
export interface CreateCorrectionReplyRequest {
  text: string;
}
export const CORRECTION_REPLY_MAX = 2000;
/** The replies a correction read carries (its latest), and the page size of the older ones. */
export const CORRECTION_REPLIES_SHOWN = 50;

export type CreateCorrectionRequest =
  | { type: 'scenario'; anchor: ScenarioAnchor; description: string; caseNo?: number; caseRef?: string; assigneeId?: string }
  | { type: 'dessin'; assetId: string; anchor: DessinAnchor; description: string; caseRef?: string; assigneeId?: string };

export interface UpdateCorrectionRequest {
  status?: CorrectionStatus;
  /** Feedback round 2 (2026-09-01) — (re)assign after creation; null unassigns. Must be a member. */
  assigneeId?: string | null;
}

export interface CorrectionListQuery {
  type?: CorrectionType;
  status?: CorrectionStatus;
  page?: number;
}
export interface CorrectionListResponse {
  items: CorrectionDto[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}
export const CORRECTIONS_PAGE_SIZE = 50;

export interface ReviewVersionItem {
  version: number;
  authorName: string;
  createdAt: string;
  note: string | null;
}
export interface ReviewFileItem {
  assetId: string;
  filename: string;
  type: string;
  surface: 'scenario' | 'dessin';
  currentVersion: number;
  /** Studio 1D — the Atelier groups the planche's files by kind; null on pre-rework files. */
  kind?: AssetKind | null;
}
export interface ReviewPayload {
  pageId: string;
  pageTitle: string;
  stage: string;
  project: { slug: string; title: string };
  members: { accountId: string; displayName: string; avatar: string | null }[];
  files: ReviewFileItem[];
  selected: {
    assetId: string;
    surface: 'scenario' | 'dessin';
    fromVersion: number;
    toVersion: number;
    versions: ReviewVersionItem[];
    // scenario surface:
    fromHtml: string | null;
    toHtml: string | null;
    // dessin surface:
    fromImageUrl: string | null;
    toImageUrl: string | null;
  } | null; // null = no reviewable file linked
  corrections: CorrectionListResponse; // first page, unfiltered
}

export interface ValidateReviewResponse {
  stage: 'propre';
}

/** CS-24 — resolves a notification's correction refId to the review screen that shows it. */
export interface CorrectionLocationResponse {
  projectSlug: string;
  pageId: string;
  /** CS-24 follow-up — which surface actually shows this correction. The review list is dessin-only
   *  (CS-5 r4), so a `scenario` correction is read in the CS-4 editor as its tagged comment; sending
   *  one to /revision lands the reader on a list that structurally cannot contain it. */
  type: CorrectionType;
  /** The scenario asset to open in the editor (`scenario` only; null for a dessin correction). */
  assetId: string | null;
}
