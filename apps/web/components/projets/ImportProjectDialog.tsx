'use client';

// CS-12 Studio 3A « Importer » — a new manga project from planche images already drawn elsewhere. Induced
// (the redesign draws the button, not its dialog): drawn like the Studio 5A « Importer des fichiers » panel.
// The images go straight to storage (F-10 presigned, lib/assetUpload), then POST /projects/import makes the
// project and chapter 1 and queues the cards (one planche per image in file-name order, each image as the
// planche's « Encrage »); the dialog waits for that job and opens the Studio. « Réessayer » re-sends the SAME
// idempotency key whatever failed (the request, or the worker): the server re-runs that import's failed job on
// its own project, so a retry never makes a second project; an image that already went up is not re-uploaded.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PLANCHE_FORMATS, PROJECT_IMPORT_MAX_FILES, isPlancheFormat } from '@encre-et-plume/shared';
import { importProject } from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { runProjectJob } from '../../lib/projectJobs';
import { uploadAssetFile, validateAssetFile } from '../../lib/assetUpload';
import { formatBytes } from '../../lib/format';
import { useModalDialog } from '../../lib/useModalDialog';
import { newIdempotencyKey } from '../../lib/idempotency';
import { XIcon } from '../icons';
import '../studio/fichiers.css'; // the drop zone's drag-over look, shared with « Importer des fichiers »

const IMAGE = /\.(png|jpe?g|webp)$/i;
type Row = { file: File; error: string | null; progress: number | null; mediaId?: string };
const byName = (a: Row, b: Row) => a.file.name.localeCompare(b.file.name, 'fr', { numeric: true });

/** The planche-format check before any upload, where the browser can read the image (the API checks again). */
async function formatError(file: File): Promise<string | null> {
  if (typeof createImageBitmap !== 'function') return null;
  try {
    const bmp = await createImageBitmap(file);
    const ok = isPlancheFormat(bmp.width, bmp.height);
    bmp.close();
    return ok ? null : `${file.name} n’a pas le format d’une planche (B5, rapport 3:4 ou 3:2).`;
  } catch {
    return null;
  }
}

export default function ImportProjectDialog({ onClose, onImported }: { onClose: () => void; onImported: (slug: string) => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const key = useRef(newIdempotencyKey()); // one import, one key: a retry is the same request
  const abort = useRef<AbortController | null>(null);
  useEffect(() => {
    abort.current = new AbortController();
    return () => abort.current?.abort();
  }, []);
  useModalDialog(dialogRef, onClose, busy);

  async function addFiles(list: FileList | File[]) {
    const files = Array.from(list); // the input's FileList is emptied right after
    const added = await Promise.all(
      files.map(async (file) => ({
        file,
        progress: null,
        error: !IMAGE.test(file.name) ? `${file.name} : une planche est une image PNG, JPEG ou WebP.` : (validateAssetFile(file) ?? (await formatError(file))),
      })),
    );
    setRows((r) => [...r, ...added].sort(byName));
  }

  const tooMany = rows.length > PROJECT_IMPORT_MAX_FILES;
  const ready = !busy && !!title.trim() && rows.length > 0 && !tooMany && rows.every((r) => !r.error);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const files: { mediaId: string; filename: string }[] = [];
      for (const row of rows) {
        // An image uploaded by an earlier attempt keeps its media.
        const mediaId =
          row.mediaId ?? (await uploadAssetFile(row.file, (progress) => setRows((r) => r.map((x) => (x.file === row.file ? { ...x, progress } : x)))));
        setRows((r) => r.map((x) => (x.file === row.file ? { ...x, mediaId } : x)));
        files.push({ mediaId, filename: row.file.name });
      }
      const job = await runProjectJob(() => importProject({ title: title.trim(), files, idempotencyKey: key.current }), abort.current?.signal);
      if (job.projectSlug) onImported(job.projectSlug);
    } catch (e) {
      if (e instanceof DOMException) return; // the dialog went away
      setError(apiErrorMessage(e, 'L’import a échoué. Réessayez.'));
      setRows((r) => r.map((x) => ({ ...x, progress: null })));
      setBusy(false);
    }
  }

  const n = rows.length;
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
      style={{ position: 'fixed', inset: 0, zIndex: 90, background: 'rgba(22,19,15,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ep-import-project-title"
        style={{ width: 452, maxWidth: '100%', maxHeight: 'calc(100dvh - 32px)', overflowY: 'auto', background: 'var(--surface)', border: '1px solid var(--ink)', borderRadius: 4, boxShadow: '0 10px 30px rgba(20,20,20,.22)', color: 'var(--ink)' }}
      >
        <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)', display: 'flex', alignItems: 'center', gap: 10 }}>
          <span id="ep-import-project-title" style={{ fontFamily: 'var(--font-display)', fontSize: 12, letterSpacing: '.14em', textTransform: 'uppercase' }}>
            Importer un projet
          </span>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Fermer"
            style={{ marginLeft: 'auto', border: 'none', background: 'none', color: 'var(--muted2)', cursor: 'pointer', minWidth: 32, minHeight: 32, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
          >
            <XIcon size={13} />
          </button>
        </div>

        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            <label htmlFor="ep-import-project-name" style={sectionLabel}>
              Titre du projet
            </label>
            <input
              id="ep-import-project-name"
              className="ep-input"
              value={title}
              maxLength={200}
              disabled={busy}
              onChange={(e) => setTitle(e.target.value)}
              style={{ fontSize: 13, padding: '9px 11px', minHeight: 44 }}
            />
          </div>

          <div
            className="ep-fichiers-drop"
            data-over={dragOver}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (!busy && e.dataTransfer.files?.length) void addFiles(e.dataTransfer.files);
            }}
            style={{ border: '1px dashed var(--line)', borderRadius: 4, padding: '24px 14px', textAlign: 'center', fontSize: 12, color: 'var(--muted2)', lineHeight: 1.5 }}
          >
            Glissez vos planches ici, ou{' '}
            <button
              type="button"
              disabled={busy}
              onClick={() => inputRef.current?.click()}
              style={{ border: 'none', background: 'none', padding: 0, font: 'inherit', fontWeight: 700, color: 'var(--ink)', cursor: 'pointer', textDecoration: 'underline' }}
            >
              parcourir
            </button>
            .<br />
            PNG, JPEG ou WebP au format planche : {PLANCHE_FORMATS.single.width} × {PLANCHE_FORMATS.single.height} px (3:4), {PLANCHE_FORMATS.double.width} ×{' '}
            {PLANCHE_FORMATS.double.height} px pour une double (3:2).
            <input
              ref={inputRef}
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp"
              aria-label="Planches à importer"
              onChange={(e) => {
                if (e.target.files?.length) void addFiles(e.target.files);
                e.target.value = '';
              }}
              style={{ display: 'none' }}
            />
          </div>

          {n > 0 && (
            <ul aria-label="Planches" style={{ listStyle: 'none', margin: '-6px 0 0', padding: 0, display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 220, overflowY: 'auto' }}>
              {rows.map((r) => (
                <li key={`${r.file.name}-${r.file.size}-${r.file.lastModified}`} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, flexWrap: 'wrap' }}>
                  <b style={{ flex: '1 1 140px', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.file.name}</b>
                  <span style={{ color: 'var(--muted2)' }}>
                    {r.progress === null ? (
                      formatBytes(r.file.size)
                    ) : (
                      <span role="progressbar" aria-valuenow={r.progress} aria-valuemin={0} aria-valuemax={100} aria-label={`Envoi de ${r.file.name}`}>
                        {r.progress} %
                      </span>
                    )}
                  </span>
                  {!busy && (
                    <button
                      type="button"
                      onClick={() => setRows((x) => x.filter((y) => y !== r))}
                      aria-label={`Retirer ${r.file.name}`}
                      style={{ border: 'none', background: 'none', color: 'var(--muted2)', cursor: 'pointer', minWidth: 28, minHeight: 28, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                    >
                      <XIcon size={11} />
                    </button>
                  )}
                  {r.error && <span style={{ flexBasis: '100%', color: 'var(--red-text)', fontWeight: 700 }}>{r.error}</span>}
                </li>
              ))}
            </ul>
          )}

          <div style={{ fontSize: 11, color: 'var(--muted2)', lineHeight: 1.45 }}>
            Le projet s&apos;ouvre avec un chapitre 1 : une planche par image, dans l&apos;ordre des noms de fichiers.
          </div>

          {tooMany && (
            <p role="alert" style={{ margin: 0, fontSize: 12, fontWeight: 700, color: 'var(--red-text)' }}>
              {PROJECT_IMPORT_MAX_FILES} planches au plus par import : retirez-en {rows.length - PROJECT_IMPORT_MAX_FILES}.
            </p>
          )}
          {error && (
            <p role="alert" style={{ margin: 0, fontSize: 12, fontWeight: 700, color: 'var(--red-text)' }}>
              {error}
            </p>
          )}

          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" onClick={onClose} disabled={busy} className="ep-btn-secondary" style={{ flex: 1, fontSize: 12, padding: 10, minHeight: 44 }}>
              Annuler
            </button>
            <button type="button" onClick={() => void submit()} disabled={!ready} className="ep-btn-primary" style={{ flex: 1, fontSize: 12, padding: 10, minHeight: 44 }}>
              {busy ? 'Import en cours…' : error ? 'Réessayer' : `Importer ${n || 1} planche${n > 1 ? 's' : ''}`}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

const sectionLabel: React.CSSProperties = { fontSize: 10, letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--muted2)', fontWeight: 700 };
