'use client';

// CS-16 « Supprimer le projet »: leader-only card on INFOS. Two steps, both danger: the outline button
// opens the dialog, whose solid button stays disabled until the exact title is typed. The project is
// archived for PROJECT_DELETION_GRACE_DAYS days (listed under « Supprimés » in « Mes projets »), then purged.
// No restore (owner decision 2026-12-15, « No restore for now »): nothing here promises one.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { PROJECT_DELETION_GRACE_DAYS, type ApiError } from '@encre-et-plume/shared';
import { deleteProject } from '../../lib/api';
import { useScrollLock } from '../../lib/useScrollLock';
import { asideCard, asideHead, hintText } from './infos-kit';
import { useStudioProject } from './StudioProject';

export default function DeleteProject() {
  const { slug, workspace: ws } = useStudioProject();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const live = ws.chapters.find((c) => c.status === 'published' || c.status === 'scheduled');
  const online = !!live;
  if (!ws.viewer.isLeader) return null;

  return (
    <div style={{ ...asideCard, gap: 11 }}>
      <div style={asideHead}>Supprimer le projet</div>
      {online ? (
        <div style={{ fontSize: 12, lineHeight: 1.45, color: 'var(--muted)' }}>
          Dépubliez d’abord les chapitres publiés.{' '}
          {/* PUB-1: « Dépublier » lives on each chapter's Publier screen. */}
          <Link href={`/projet/${slug}/publier?ch=${live!.number}`} aria-label="Ouvrir Publier" style={{ color: 'var(--ink)', fontWeight: 700 }}>
            Publier
          </Link>
        </div>
      ) : (
        <div style={hintText}>Le projet est supprimé définitivement après {PROJECT_DELETION_GRACE_DAYS} jours.</div>
      )}
      <button ref={triggerRef} type="button" className="ep-btn-danger-outline ep-infos-tap" disabled={online} onClick={() => setOpen(true)} style={{ fontSize: 12, padding: 9 }}>
        Supprimer le projet
      </button>
      {open && <DeleteDialog title={ws.title} slug={slug} onClose={() => {
          setOpen(false);
          triggerRef.current?.focus(); // hand focus back to what opened the dialog
        }} onDone={() => router.push('/projets')} />}
    </div>
  );
}

function DeleteDialog({ title, slug, onClose, onDone }: { title: string; slug: string; onClose: () => void; onDone: () => void }) {
  useScrollLock();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => inputRef.current?.focus(), []);
  const match = typed === title;

  async function confirm() {
    if (!match || busy) return;
    setBusy(true);
    setError(null);
    try {
      await deleteProject(slug);
      onDone();
    } catch (err) {
      setError((err as ApiError)?.message ?? 'La suppression a échoué. Le projet est conservé.');
      setBusy(false);
    }
  }

  // Focus trap: Tab cycles inside the dialog, Escape cancels.
  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape' && !busy) return onClose();
    if (e.key !== 'Tab' || !dialogRef.current) return;
    const f = Array.from(dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), input'));
    if (!f.length) return;
    const first = f[0];
    const last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last.focus());
    else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
  }

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}
      style={{ position: 'fixed', inset: 0, zIndex: 80, background: 'rgba(22,19,15,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="del-project-title"
        aria-describedby="del-project-help"
        onKeyDown={onKeyDown}
        style={{ width: 420, maxWidth: '100%', maxHeight: 'calc(100dvh - 32px)', overflowY: 'auto', background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 4, padding: 20, boxSizing: 'border-box' }}
      >
        <h2 id="del-project-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 18, textTransform: 'uppercase', margin: '0 0 8px' }}>
          Supprimer le projet
        </h2>
        <p style={{ fontSize: 13, lineHeight: 1.5, color: 'var(--ink2)', margin: '0 0 14px' }}>
          Le projet est archivé pendant {PROJECT_DELETION_GRACE_DAYS} jours, puis supprimé définitivement. Les membres du groupe perdent l’accès
          et sont prévenus. Les crédits et les revenus déjà gagnés sont conservés.
        </p>
        <label htmlFor="del-project-input" className="ep-label" id="del-project-help">
          Tapez le titre exact du projet pour confirmer : <b>{title}</b>
        </label>
        <input
          ref={inputRef}
          id="del-project-input"
          className="ep-input"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void confirm()}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={typed.length > 0 && !match ? true : undefined}
        />
        {error && (
          <p role="alert" className="ep-error" style={{ marginTop: 10 }}>
            {error}
          </p>
        )}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: 16 }}>
          <button type="button" className="ep-btn-secondary" onClick={onClose} disabled={busy} style={{ minHeight: 44, padding: '8px 16px', fontSize: 13 }}>
            Annuler
          </button>
          <button type="button" className="ep-btn-danger" disabled={!match || busy} onClick={() => void confirm()} style={{ minHeight: 44, padding: '8px 16px', fontSize: 13 }}>
            {busy ? 'Suppression en cours…' : 'Supprimer définitivement'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
