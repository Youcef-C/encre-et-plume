// CS-9 / 5F « Exporter » and CS-12 « Dupliquer » — background jobs on a project, polled by the person
// who asked. The API answers at once with a `pending` job; the `project-jobs` queue builds the file (or
// the copy) off the request path; GET /project-jobs/:id gives the signed download (F-10) once ready.

/** The redesign's 5F « Exporter » menu, in its order. « Le chapitre » needs a chapter, « Le tome » not. */
export const PROJECT_EXPORT_FORMATS = [
  'chapter-pdf', // « PDF planches » (B5)
  'chapter-png', // « Images PNG » (.zip)
  'chapter-docx', // « Scénario » (.docx)
  'chapter-csv', // « Scénario découpé en cases » (.csv)
  'tome-print', // « PDF prêt-presse » (fonds perdus; every planche validated)
  'tome-dossier', // « Dossier éditeur » (fiche + planches, one PDF)
  'project-archive', // « Sources complètes » and the Projets « Exporter le projet » (.zip)
] as const;
export type ProjectExportFormat = (typeof PROJECT_EXPORT_FORMATS)[number];
export const CHAPTER_EXPORT_FORMATS: readonly ProjectExportFormat[] = ['chapter-pdf', 'chapter-png', 'chapter-docx', 'chapter-csv'];

/** An export file stays downloadable this long, then the nightly sweep deletes it. */
export const PROJECT_EXPORT_TTL_DAYS = 7;
/** At most this many jobs in flight per person (exports are CPU and storage heavy). */
export const PROJECT_JOBS_IN_FLIGHT_MAX = 3;

export type ProjectJobStatus = 'pending' | 'ready' | 'failed';

/** POST /projects/:slug/exports */
export interface CreateProjectExportRequest {
  format: ProjectExportFormat;
  chapterId?: string; // required for CHAPTER_EXPORT_FORMATS
}

/** POST /projects/:slug/exports, POST /projects/:slug/duplicate, POST /projects/import, GET /project-jobs/:id */
export interface ProjectJobItem {
  id: string;
  format: ProjectExportFormat | 'duplicate' | 'import';
  status: ProjectJobStatus;
  /** Ready export: a short-lived signed download URL. */
  url: string | null;
  /** Ready duplicate or import: the new project's slug. */
  projectSlug: string | null;
  /** Failed: the French reason. */
  error: string | null;
  /** Ready with a caveat for its person (« Le scénario partagé n’est pas copié. »). */
  note?: string | null;
  createdAt: string;
}

/** Payload of the `project-jobs` queue (the row holds everything else). */
export interface ProjectJobPayload {
  jobId: string;
}

// ── CS-12 « Importer » (Projets): a new manga project from planche images ─────────────────────────────

/** At most this many planches per import (one chapter). */
export const PROJECT_IMPORT_MAX_FILES = 200;

/**
 * POST /projects/import — the images are uploaded first (F-10 presigned, kind `asset`), in reading order. The
 * answer is the `import` job (the cards and files are made by the worker); `idempotencyKey` (one per import, made
 * by the client) makes a retried request return the same job instead of a second project.
 */
export interface ImportProjectRequest {
  title: string;
  files: { mediaId: string; filename: string }[];
  idempotencyKey: string;
}

/** A job still pending after this long lost its worker: it counts as failed (dedup, cap, status). */
export const PROJECT_JOB_STALE_MINUTES = 30;
