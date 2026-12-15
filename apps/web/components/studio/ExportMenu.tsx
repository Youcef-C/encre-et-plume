'use client';

// CS-9 / Studio 5F « Exporter » — the redesign's menu (`Studio - Directions` #5f), in the Publier header
// (« Exporter ▾ ») and in the Studio bar (« Exporter »). Each entry queues its export (POST
// /projects/:slug/exports), waits for the worker (lib/projectJobs) and starts the download of the signed
// file; a refusal (no scenario, planches not validated…) reads under the list. « Le chapitre » exports the
// current chapter. A novel has no planches: it keeps the manuscript, the dossier and the sources.
// Deviation: « Sources complètes » shows « .zip » where the redesign prints a size (the archive's size is only
// known once built).
import { useEffect, useRef, useState } from 'react';
import { CHAPTER_EXPORT_FORMATS, type ProjectExportFormat } from '@encre-et-plume/shared';
import Parts from '../Parts';
import { anchoredPanelStyle, useAnchoredPopover } from '../useAnchoredPopover';
import { CaretDownIcon } from '../icons';
import { createProjectExport } from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { downloadFile, runProjectJob } from '../../lib/projectJobs';
import { useStudioProject } from './StudioProject';
import './publier.css';

const EXPORTS: { group: string; items: { format: ProjectExportFormat; label: string; meta: string }[] }[] = [
  {
    group: 'Le chapitre',
    items: [
      { format: 'chapter-pdf', label: 'PDF planches', meta: 'B5' },
      { format: 'chapter-png', label: 'Images PNG', meta: '.zip' },
      { format: 'chapter-docx', label: 'Scénario', meta: '.docx' },
      { format: 'chapter-csv', label: 'Scénario découpé en cases', meta: '.csv' },
    ],
  },
  {
    group: 'Le tome',
    items: [
      { format: 'tome-print', label: 'PDF prêt-presse', meta: 'fonds perdus' },
      { format: 'tome-dossier', label: 'Dossier éditeur', meta: 'PDF ＋ fiche' },
      { format: 'project-archive', label: 'Sources complètes', meta: '.zip' },
    ],
  },
];
const NOVEL_EXPORTS = new Set<ProjectExportFormat>(['chapter-docx', 'tome-dossier', 'project-archive']);

export default function ExportMenu({ variant = 'page' }: { variant?: 'page' | 'bar' }) {
  const { slug, workspace, chapter, chapterPages } = useStudioProject();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<ProjectExportFormat[]>([]);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => {
    abort.current = new AbortController();
    return () => abort.current?.abort(); // leaving the screen stops the wait (the file stays in the job)
  }, []);
  const width = 290;
  const { rootRef, triggerRef, panelRef, pos } = useAnchoredPopover(
    open,
    (restoreFocus) => {
      setOpen(false);
      if (restoreFocus) triggerRef.current?.focus();
    },
    { width },
  );

  const novel = !!workspace.novel;
  const groups = EXPORTS.map((g) => ({
    ...g,
    items: g.items.filter((it) => (!novel || NOVEL_EXPORTS.has(it.format)) && (chapter || !CHAPTER_EXPORT_FORMATS.includes(it.format))),
  })).filter((g) => g.items.length > 0);

  async function run(format: ProjectExportFormat) {
    if (busy.includes(format)) return;
    setError(null);
    setBusy((b) => [...b, format]);
    try {
      const body = CHAPTER_EXPORT_FORMATS.includes(format) ? { format, chapterId: chapter!.id } : { format };
      const job = await runProjectJob(() => createProjectExport(slug, body), abort.current?.signal);
      if (job.url) downloadFile(job.url);
    } catch (e) {
      if (!(e instanceof DOMException)) setError(apiErrorMessage(e, 'L’export a échoué. Réessayez dans un instant.'));
    } finally {
      setBusy((b) => b.filter((f) => f !== format));
    }
  }

  return (
    <div ref={rootRef} className={variant === 'bar' ? 'ep-studio-hide-sm' : undefined}>
      <button
        ref={triggerRef}
        type="button"
        className={variant === 'bar' ? 'ep-studio-ctl ep-studio-ctl--tall' : 'ep-btn-secondary ep-pub-tap'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-busy={busy.length > 0 || undefined}
        onClick={() => setOpen((o) => !o)}
        style={variant === 'bar' ? undefined : { fontSize: 12, padding: '9px 14px', display: 'inline-flex', alignItems: 'center', gap: 6 }}
      >
        Exporter {variant === 'page' && <CaretDownIcon size={9} />}
      </button>
      {open && (
        <div ref={panelRef} role="menu" aria-label="Exporter" style={{ ...anchoredPanelStyle(pos, width), zIndex: 60, boxShadow: '0 8px 26px rgba(20,20,20,.2)', color: 'var(--ink)' }}>
          <div style={{ padding: '11px 14px', borderBottom: '1px solid var(--line)', fontFamily: 'var(--font-display)', fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase' }}>
            Exporter
          </div>
          <div style={{ padding: '6px 0', fontSize: 13 }}>
            {groups.map((g, gi) => (
              <div key={g.group} role="group" aria-label={g.group}>
                <div className="ep-pub-k" style={{ padding: '5px 14px', ...(gi > 0 ? { borderTop: '1px solid var(--line)', marginTop: 5, paddingTop: 10 } : {}) }}>
                  {g.group}
                </div>
                {g.items.map((it) => {
                  const running = busy.includes(it.format);
                  return (
                    <button
                      key={it.format}
                      type="button"
                      role="menuitem"
                      aria-busy={running || undefined}
                      className="ep-menu-item ep-pub-export"
                      style={{ fontWeight: it.format === 'chapter-pdf' ? 700 : 400 }}
                      onClick={() => void run(it.format)}
                    >
                      {it.label}
                      <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--muted2)', fontWeight: 400 }}>
                        {running ? 'Préparation…' : <Parts items={[it.format === 'chapter-pdf' && `${chapterPages.length} p.`, it.meta]} />}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          {error && (
            <p role="alert" style={{ margin: 0, padding: '9px 14px', borderTop: '1px solid var(--line)', fontSize: 12, fontWeight: 700, color: 'var(--red-text)', lineHeight: 1.45 }}>
              {error}
            </p>
          )}
          <div style={{ padding: '11px 14px', background: 'var(--surface2)', borderTop: '1px solid var(--line)', fontSize: 11, color: 'var(--muted)', lineHeight: 1.45 }}>
            Les planches non validées sortent filigranées. L&apos;export prêt-presse demande les {workspace.pages.length} planches validées.
          </div>
        </div>
      )}
    </div>
  );
}
