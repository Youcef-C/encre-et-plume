'use client';

// CS-16 « Supprimer le projet »: leader-only card on INFOS. Two steps, both danger: the outline button
// opens the dialog, whose solid button stays disabled until the exact title is typed. The project is
// archived for PROJECT_DELETION_GRACE_DAYS days (listed under « Supprimés » in « Mes projets »), then purged.
// No restore (owner decision 2026-12-15, « No restore for now »): nothing here promises one.
// Owner 2026-12-17: deleting takes the published and scheduled chapters offline (no more « Dépubliez d'abord »).
// The dialog states what goes with the server's counts and, while anything is online, asks the readers
// acknowledgement; the server re-checks the title and the acknowledgement. The work's live supports stop with it
// (owner 2026-12-17, « Cancel and notify »): the dialog says how many.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { PROJECT_DELETION_GRACE_DAYS, type ApiError, type ProjectDeletionPreview } from '@encre-et-plume/shared';
import { deleteProject, getProjectDeletionPreview } from '../../lib/api';
import { useScrollLock } from '../../lib/useScrollLock';
import { useReadOnly } from '../../lib/viewAs';
import OnBrandCheckbox from '../form/OnBrandCheckbox';
import { asideCard, asideHead, hintText } from './infos-kit';
import { useStudioProject } from './StudioProject';

const count = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

/** « 3 chapitres publiés et 1 programmé seront retirés de la lecture. » (null when nothing is online). */
function chaptersLine(published: number, scheduled: number): string | null {
  if (!published && !scheduled) return null;
  const what =
    published && scheduled
      ? `${count(published, 'chapitre publié', 'chapitres publiés')} et ${count(scheduled, 'programmé', 'programmés')}`
      : published
        ? count(published, 'chapitre publié', 'chapitres publiés')
        : count(scheduled, 'chapitre programmé', 'chapitres programmés');
  return `${what} ${published + scheduled > 1 ? 'seront retirés' : 'sera retiré'} de la lecture.`;
}

function membersLine(n: number): string {
  if (n === 0) return 'Personne d’autre n’a accès au projet.';
  if (n === 1) return 'L’autre membre du groupe reçoit une notification et perd l’accès.';
  return `Les ${n} autres membres du groupe reçoivent une notification et perdent l’accès.`;
}

export default function DeleteProject() {
  const { slug, workspace: ws } = useStudioProject();
  const router = useRouter();
  const { lock } = useReadOnly(); // « Voir en tant que »
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  if (!ws.viewer.isLeader) return null;

  return (
    <div style={{ ...asideCard, gap: 11 }}>
      <div style={asideHead}>Supprimer le projet</div>
      <div style={hintText}>Le projet est supprimé définitivement après {PROJECT_DELETION_GRACE_DAYS} jours.</div>
      <button ref={triggerRef} type="button" className="ep-btn-danger-outline ep-infos-tap" onClick={() => setOpen(true)} {...lock} style={{ fontSize: 12, padding: 9 }}>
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
  const { lock } = useReadOnly();
  const [typed, setTyped] = useState('');
  const [ack, setAck] = useState(false);
  const [preview, setPreview] = useState<ProjectDeletionPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => {
    let alive = true;
    getProjectDeletionPreview(slug)
      .then((p) => alive && setPreview(p))
      .catch(() => alive && setError('Impossible de vérifier ce que la suppression retire. Fermez et réessayez.'));
    return () => {
      alive = false;
    };
  }, [slug]);
  const match = typed === title;
  const online = !!preview && preview.published + preview.scheduled > 0;
  const ready = match && !!preview && (!online || ack) && !busy;
  const chapters = preview && chaptersLine(preview.published, preview.scheduled);
  const purge = preview && new Date(preview.purgeAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });

  async function confirm() {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await deleteProject(slug, { title: typed, acknowledge: ack });
      onDone();
    } catch (err) {
      setError((err as ApiError)?.message ?? 'La suppression a échoué. Le projet est conservé.');
      setBusy(false);
      // A chapter published since the dialog opened makes the server ask for the acknowledgement: show it.
      getProjectDeletionPreview(slug).then(setPreview, () => {});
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
        aria-describedby="del-project-consequences"
        onKeyDown={onKeyDown}
        style={{ width: 420, maxWidth: '100%', maxHeight: 'calc(100dvh - 32px)', overflowY: 'auto', background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 4, padding: 20, boxSizing: 'border-box' }}
      >
        <h2 id="del-project-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 18, textTransform: 'uppercase', margin: '0 0 8px' }}>
          Supprimer le projet
        </h2>
        <div id="del-project-consequences" aria-live="polite" style={{ fontSize: 13, lineHeight: 1.5, color: 'var(--ink2)', margin: '0 0 14px' }}>
          {!preview ? (
            !error && <p style={{ margin: 0 }}>Vérification de ce que la suppression retire…</p>
          ) : (
            <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4 }}>
              {chapters && <li style={{ color: 'var(--ink)', fontWeight: 700 }}>{chapters}</li>}
              {preview.openCalls > 0 && (
                <li>
                  {count(preview.openCalls, 'appel ouvert', 'appels ouverts')} {preview.openCalls > 1 ? 'seront fermés' : 'sera fermé'}.
                </li>
              )}
              {preview.supports > 0 && (
                <li>
                  {preview.supports > 1
                    ? `Les ${preview.supports} soutiens en cours seront arrêtés, sans nouveau prélèvement.`
                    : 'Le soutien en cours sera arrêté, sans nouveau prélèvement.'}
                </li>
              )}
              <li>{membersLine(preview.members)}</li>
              <li>
                Le projet est archivé pendant {PROJECT_DELETION_GRACE_DAYS} jours, puis supprimé définitivement le {purge}.
              </li>
              <li>Les crédits et les revenus déjà gagnés sont conservés.</li>
            </ul>
          )}
        </div>
        <label htmlFor="del-project-input" className="ep-label">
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
        {online && (
          <OnBrandCheckbox
            label="Je comprends que le lectorat n’aura plus accès à ces chapitres."
            checked={ack}
            onChange={(e) => setAck(e.target.checked)}
            disabled={busy}
            style={{ display: 'flex', marginTop: 12, minHeight: 44, fontSize: 13, lineHeight: 1.4 }}
          />
        )}
        {error && (
          <p role="alert" className="ep-error" style={{ marginTop: 10 }}>
            {error}
          </p>
        )}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: 16 }}>
          <button type="button" className="ep-btn-secondary" onClick={onClose} disabled={busy} style={{ minHeight: 44, padding: '8px 16px', fontSize: 13 }}>
            Annuler
          </button>
          <button type="button" className="ep-btn-danger" disabled={!ready} {...lock} onClick={() => void confirm()} style={{ minHeight: 44, padding: '8px 16px', fontSize: 13 }}>
            {busy ? 'Suppression en cours…' : 'Supprimer définitivement'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
