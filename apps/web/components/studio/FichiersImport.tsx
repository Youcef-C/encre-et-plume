'use client';

// Studio 5A « Importer des fichiers » — the ONE way in (the header's « ＋ Importer »). The type decides
// the destination: a « planche » type names a planche, a « chapitre » type the current chapter, a
// « projet » type the whole project — never « the open planche ». Uploads stay direct-to-storage
// through the F-10 presigned flow (lib/assetUpload); the API only registers / versions / links.
// CS-3 « Lien · URL » (induced: the story's source, not drawn in 5A): « Depuis un lien » imports a URL
// into the same destination through POST /assets/from-url (SSRF-guarded server fetch). The story's
// « Tablette » / « Cloud » sources are not drawn in the redesign and have no integration: not rendered.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ASSET_KIND_META,
  ASSET_KINDS,
  DRAWING_SOURCE_EXTENSIONS,
  MAX_ASSET_BYTES,
  MAX_UPLOAD_BYTES,
  PLANCHE_FORMATS,
  chapterPageNumbers,
  type AssetItem,
  type AssetKind,
  type WorkspaceChapter,
  type WorkspacePage,
} from '@encre-et-plume/shared';
import { addAssetVersion, createProjectAsset, createProjectAssetFromUrl, listProjectAssets } from '../../lib/api';
import { LINK_PROPOSED_NOTICE, PROPOSED_NOTICE, uploadAssetFile, validateAssetFile } from '../../lib/assetUpload';
import { apiErrorMessage } from '../../lib/apiError';
import { formatBytes } from '../../lib/format';
import { useScrollLock } from '../../lib/useScrollLock';
import OnBrandCheckbox from '../form/OnBrandCheckbox';
import OnBrandSelect from '../form/OnBrandSelect';
import Parts from '../Parts';
import { XIcon } from '../icons';

const ACCEPT_ATTR = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/avif',
  'application/pdf',
  'text/plain',
  '.docx',
  ...DRAWING_SOURCE_EXTENSIONS.map((e) => `.${e}`),
].join(',');
const MB = (b: number) => Math.round(b / 1_048_576);
// Kinds that usually hold ONE current file per destination → « Remplacer » starts checked (as drawn).
const REPLACE_BY_DEFAULT = new Set<AssetKind>(['encrage', 'nemu', 'lettrage', 'scenario', 'couverture']);

type Row = { file: File; status: 'idle' | 'uploading' | 'processing' | 'error'; progress: number; message?: string };

const pad = (n: number) => String(n).padStart(2, '0');

export default function FichiersImport({
  slug,
  chapter,
  chapterPages,
  meId,
  onImported,
  onClose,
}: {
  slug: string;
  chapter: WorkspaceChapter | null;
  chapterPages: WorkspacePage[];
  meId: string | null;
  /** A file landed — the parent refreshes its lists (CS-19: a notice when the head did not move, or when the
   *  planche link is only proposed, Q3). */
  onImported: (notice: string | null) => void;
  onClose: () => void;
}) {
  useScrollLock();
  const numbers = chapterPageNumbers(chapterPages);
  const plancheLabel = (i: number) => {
    const n = numbers[i];
    return n ? `Planche ${n.from === n.to ? pad(n.from) : `${pad(n.from)}–${pad(n.to)}`}` : 'Planche';
  };
  const chLabel = chapter ? (chapter.number === 0 ? 'Prologue' : `Ch. ${chapter.number}`) : '';
  const available = (k: AssetKind) => {
    const scope = ASSET_KIND_META[k].scope;
    return scope === 'projet' || (scope === 'chapitre' ? !!chapter : chapterPages.length > 0);
  };

  const [kind, setKind] = useState<AssetKind>(available('encrage') ? 'encrage' : 'ressource');
  const held = chapterPages.find((p) => p.assignees[0]?.accountId === meId);
  const [pageId, setPageId] = useState(held?.id ?? chapterPages[0]?.id ?? '');
  const [rows, setRows] = useState<Row[]>([]);
  const [replace, setReplace] = useState(true);
  const [notify, setNotify] = useState(false);
  const [current, setCurrent] = useState<AssetItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [link, setLink] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const browseRef = useRef<HTMLButtonElement>(null);
  const titleId = 'ep-fichiers-import-title';

  const scope = ASSET_KIND_META[kind].scope;
  const destination = scope === 'planche' ? { pageId } : scope === 'chapitre' && chapter ? { chapterId: chapter.id } : {};

  useEffect(() => browseRef.current?.focus(), []);

  // The destination's current file of this type — what « Remplacer la version courante » would version.
  useEffect(() => {
    setCurrent(null);
    setReplace(REPLACE_BY_DEFAULT.has(kind));
    if (scope === 'projet' || (scope === 'planche' && !pageId) || (scope === 'chapitre' && !chapter)) return;
    let alive = true;
    listProjectAssets(slug, { kind, ...(scope === 'planche' ? { pageId } : { chapterId: chapter!.id }) })
      .then((res) => alive && setCurrent(res.items[0] ?? null))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [slug, kind, scope, pageId, chapter]);

  function addFiles(list: FileList | File[]) {
    // Copy NOW: the input's FileList is live and is emptied right after (value = '') — an updater run
    // later would see nothing.
    const added = Array.from(list).map((file) => ({ file, status: 'idle' as const, progress: 0, message: validateAssetFile(file) ?? undefined }));
    setRows((r) => [...r, ...added]);
  }
  const patch = (file: File, p: Partial<Row>) => setRows((r) => r.map((x) => (x.file === file ? { ...x, ...p } : x)));

  const pending = rows.filter((r) => r.status !== 'uploading' && r.status !== 'processing');
  const url = link.trim();
  const canReplace = !!current && rows.length === 1 && !url;
  const ready = (pending.length > 0 || !!url) && !busy && available(kind) && (scope !== 'planche' || !!pageId);
  const noticeFor = (item: AssetItem | undefined) =>
    item?.proposedVersion != null ? PROPOSED_NOTICE : scope === 'planche' && item?.proposedLinks?.some((l) => l.pageId === pageId) ? LINK_PROPOSED_NOTICE : null;

  async function submit() {
    setBusy(true);
    let left = 0;
    for (const row of pending) {
      const invalid = validateAssetFile(row.file);
      if (invalid) {
        patch(row.file, { status: 'error', message: invalid });
        left++;
        continue;
      }
      try {
        patch(row.file, { status: 'uploading', progress: 0, message: undefined });
        const mediaId = await uploadAssetFile(row.file, (progress) => patch(row.file, { progress }));
        patch(row.file, { status: 'processing' });
        const item =
          canReplace && replace && current
            ? await addAssetVersion(slug, current.id, { mediaId, ...(notify ? { notifyGroup: true } : {}) })
            : await createProjectAsset(slug, { mediaId, filename: row.file.name, kind, ...destination, ...(notify ? { notifyGroup: true } : {}) });
        setRows((r) => r.filter((x) => x.file !== row.file));
        onImported(noticeFor(item));
      } catch (e) {
        const message = e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : null;
        patch(row.file, { status: 'error', message: message || 'Échec de l’import. Réessayez.' });
        left++;
      }
    }
    if (url) {
      setLinkError(null);
      try {
        const item = await createProjectAssetFromUrl(slug, { url, kind, ...destination, ...(notify ? { notifyGroup: true } : {}) });
        setLink('');
        onImported(noticeFor(item));
      } catch (e) {
        setLinkError(apiErrorMessage(e, 'Ce lien n’a pas pu être importé.'));
        left++;
      }
    }
    setBusy(false);
    if (left === 0) onClose();
  }

  const count = pending.length + (url ? 1 : 0) || rows.length || 1;

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
      style={{ position: 'fixed', inset: 0, zIndex: 90, background: 'rgba(22,19,15,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !busy) {
            e.stopPropagation();
            onClose();
          }
        }}
        style={{
          width: 452,
          maxWidth: '100%',
          maxHeight: 'calc(100dvh - 32px)',
          overflowY: 'auto',
          background: 'var(--surface)',
          border: '1px solid var(--ink)',
          borderRadius: 4,
          boxShadow: '0 10px 30px rgba(20,20,20,.22)',
          color: 'var(--ink)',
        }}
      >
        <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)', display: 'flex', alignItems: 'center', gap: 10 }}>
          <span id={titleId} style={{ fontFamily: 'var(--font-display)', fontSize: 12, letterSpacing: '.14em', textTransform: 'uppercase' }}>
            Importer des fichiers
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
              if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
            }}
            style={{ border: '1px dashed var(--line)', borderRadius: 4, padding: '24px 14px', textAlign: 'center', fontSize: 12, color: 'var(--muted2)', lineHeight: 1.5 }}
          >
            Glissez vos fichiers ici, ou{' '}
            <button
              ref={browseRef}
              type="button"
              onClick={() => inputRef.current?.click()}
              style={{ border: 'none', background: 'none', padding: 0, font: 'inherit', fontWeight: 700, color: 'var(--ink)', cursor: 'pointer', textDecoration: 'underline' }}
            >
              parcourir
            </button>
            .<br />
            <Parts items={['PSD, PNG, TIFF, PDF, DOCX', `${MB(MAX_ASSET_BYTES)} Mo par fichier de dessin, ${MB(MAX_UPLOAD_BYTES)} Mo pour les images et textes`]} />
            <input
              ref={inputRef}
              type="file"
              multiple
              accept={ACCEPT_ATTR}
              aria-label="Fichiers à importer"
              onChange={(e) => {
                if (e.target.files?.length) addFiles(e.target.files);
                e.target.value = '';
              }}
              style={{ display: 'none' }}
            />
          </div>

          {rows.length > 0 && (
            <ul style={{ listStyle: 'none', margin: '-6px 0 0', padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
              {rows.map((r) => (
                <li key={`${r.file.name}-${r.file.size}-${r.file.lastModified}`} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, flexWrap: 'wrap' }}>
                  <b style={{ flex: '1 1 140px', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.file.name}</b>
                  <span style={{ color: 'var(--muted2)' }}>
                    {r.status === 'uploading' ? (
                      <span role="progressbar" aria-valuenow={r.progress} aria-valuemin={0} aria-valuemax={100} aria-label={`Envoi de ${r.file.name}`}>
                        {r.progress} %
                      </span>
                    ) : r.status === 'processing' ? (
                      'Optimisation…'
                    ) : (
                      formatBytes(r.file.size)
                    )}
                  </span>
                  {r.status !== 'uploading' && r.status !== 'processing' && (
                    <button
                      type="button"
                      onClick={() => setRows((x) => x.filter((y) => y !== r))}
                      aria-label={`Retirer ${r.file.name}`}
                      style={{ border: 'none', background: 'none', color: 'var(--muted2)', cursor: 'pointer', minWidth: 28, minHeight: 28, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                    >
                      <XIcon size={11} />
                    </button>
                  )}
                  {r.message && (
                    <span role="alert" style={{ flexBasis: '100%', color: 'var(--red-text)', fontWeight: 700 }}>
                      {r.message}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            <label htmlFor="ep-fichiers-link" style={sectionLabel}>
              Depuis un lien
            </label>
            <input
              id="ep-fichiers-link"
              type="url"
              inputMode="url"
              className="ep-input"
              placeholder="https://"
              value={link}
              disabled={busy}
              onChange={(e) => {
                setLink(e.target.value);
                setLinkError(null);
              }}
              style={{ fontSize: 13, padding: '9px 11px', minHeight: 44 }}
            />
            {linkError && (
              <span role="alert" style={{ fontSize: 12, color: 'var(--red-text)', fontWeight: 700 }}>
                {linkError}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            <div id="ep-fichiers-kind-label" style={sectionLabel}>
              Type de fichier
            </div>
            <div role="radiogroup" aria-labelledby="ep-fichiers-kind-label" className="ep-fichiers-kinds">
              {ASSET_KINDS.map((k) => {
                const meta = ASSET_KIND_META[k];
                const disabled = !available(k) || busy;
                return (
                  <label key={k} className="ep-fichiers-kind" data-on={kind === k} data-disabled={disabled}>
                    <input
                      type="radio"
                      name="ep-fichiers-kind"
                      value={k}
                      checked={kind === k}
                      disabled={disabled}
                      onChange={() => setKind(k)}
                      aria-label={meta.label}
                      style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}
                    />
                    <span className="ep-fichiers-dot" aria-hidden="true" />
                    {meta.label}
                    <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--muted2)', fontWeight: 400 }}>{meta.scope}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            <div style={sectionLabel}>Rattacher à</div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'stretch' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <OnBrandSelect
                  aria-label="Planche"
                  value={scope === 'planche' ? pageId : ''}
                  disabled={scope !== 'planche' || chapterPages.length === 0 || busy}
                  onChange={(e) => setPageId(e.target.value)}
                  style={{ background: 'var(--surface2)', fontSize: 13, padding: '9px 11px', minHeight: 44 }}
                >
                  {scope !== 'planche' && <option value="">Aucune planche</option>}
                  {chapterPages.length === 0 && scope === 'planche' && <option value="">Aucune planche dans ce chapitre</option>}
                  {chapterPages.map((p, i) => (
                    <option key={p.id} value={p.id}>
                      {`${plancheLabel(i)} : ${p.title}`}
                    </option>
                  ))}
                </OnBrandSelect>
              </div>
              <span
                aria-current={scope !== 'planche' ? 'true' : undefined}
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  border: `1px solid ${scope !== 'planche' ? 'var(--ink)' : 'var(--line)'}`,
                  padding: '9px 12px',
                  whiteSpace: 'nowrap',
                  flex: '0 0 auto',
                  display: 'inline-flex',
                  alignItems: 'center',
                  color: scope === 'planche' ? 'var(--muted)' : 'var(--ink)',
                }}
              >
                {scope === 'projet' ? 'Tout le projet' : chapter ? `${chLabel} entier` : 'Aucun chapitre'}
              </span>
            </div>
            <div style={{ fontSize: 11, color: 'var(--muted2)', lineHeight: 1.45 }}>
              Un type « planche » demande une planche ; un type « chapitre » se rattache au {chLabel || 'chapitre'} et n&apos;apparaît
              sur aucune planche.
            </div>
            {scope === 'planche' && (
              <div style={{ borderLeft: '2px solid var(--red)', background: 'var(--red-soft)', padding: '9px 11px', fontSize: 11, lineHeight: 1.5, color: 'var(--ink)' }}>
                <b>Format imposé pour les types « planche » :</b> B5 manga, {PLANCHE_FORMATS.single.width} × {PLANCHE_FORMATS.single.height} px
                (rapport 3:4) pour une page simple, {PLANCHE_FORMATS.double.width} × {PLANCHE_FORMATS.double.height} px (3:2) pour une double.
                Tout fichier au mauvais rapport est refusé à l&apos;import.
              </div>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 7, borderTop: '1px solid var(--line)', paddingTop: 14 }}>
            {canReplace && current && (
              <OnBrandCheckbox
                checked={replace}
                onChange={(e) => setReplace(e.target.checked)}
                disabled={busy}
                label={
                  <span style={{ fontSize: 12 }} title={current.filename}>
                    Remplacer la version courante{' '}
                    <span style={{ color: 'var(--muted2)' }}>
                      (v{current.currentVersion} → v{current.currentVersion + 1})
                    </span>
                  </span>
                }
              />
            )}
            <OnBrandCheckbox
              checked={notify}
              onChange={(e) => setNotify(e.target.checked)}
              disabled={busy}
              label={<span style={{ fontSize: 12, color: 'var(--muted)' }}>Prévenir le groupe</span>}
            />
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" onClick={onClose} disabled={busy} className="ep-btn-secondary" style={{ flex: 1, fontSize: 12, padding: 10, minHeight: 44 }}>
              Annuler
            </button>
            <button type="button" onClick={() => void submit()} disabled={!ready} className="ep-btn-primary" style={{ flex: 1, fontSize: 12, padding: 10, minHeight: 44 }}>
              {busy ? 'Import…' : `Importer ${count} fichier${count > 1 ? 's' : ''}`}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

const sectionLabel: React.CSSProperties = {
  fontSize: 10,
  letterSpacing: '.14em',
  textTransform: 'uppercase',
  color: 'var(--muted2)',
  fontWeight: 700,
};
