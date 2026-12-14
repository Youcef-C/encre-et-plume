'use client';

// AD-4: the revoke flow (motif dialog), the restore confirm and the revoked banner, shared by the work page
// (WorkHero), the illustration viewer and the « Contenus » console. The API is the authority (RolesGuard:
// admin + maintainer); the account role here only decides what to show.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CONTENT_MOTIF_MAX, type AccountSummary, type ContentModeration, type ContentType } from '@encre-et-plume/shared';
import { setContentStatus } from '../../lib/api';
import { useModalDialog } from '../../lib/useModalDialog';
import ConfirmDialog from '../projet/ConfirmDialog';
import Parts from '../Parts';
import Spinner from '../Spinner';
import Toast from '../Toast';
import { WarningIcon } from '../icons';

const TOAST_MS = 4000;

const COPY: Record<ContentType, { revoke: string; hide: string; restore: string; revoked: string; restored: string; intro: string; restoreIntro: string }> = {
  work: {
    revoke: "Révoquer l'œuvre",
    hide: "Masquer l'œuvre",
    restore: "Rétablir l'œuvre",
    revoked: 'Œuvre révoquée',
    restored: 'Œuvre rétablie',
    intro: "L'œuvre sera rendue invisible sur la plateforme. Elle n'est pas supprimée et pourra être rétablie. Les personnes créditées recevront le motif.",
    restoreIntro: 'Elle redevient visible pour le public. Les personnes créditées sont prévenues.',
  },
  illustration: {
    revoke: "Révoquer l'illustration",
    hide: "Masquer l'illustration",
    restore: "Rétablir l'illustration",
    revoked: 'Illustration révoquée',
    restored: 'Illustration rétablie',
    intro: "L'illustration sera rendue invisible sur la plateforme. Elle n'est pas supprimée et pourra être rétablie. L'artiste recevra le motif.",
    restoreIntro: "Elle redevient visible pour le public. Une notification est envoyée à l'artiste.",
  },
};

const fmt = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
const errorText = (err: unknown) => (err as { message?: string } | null)?.message ?? "L'action a échoué.";

/** The editorial staff (admin, maintainer): who sees the moderation bar. */
export const isModerationStaff = (account: AccountSummary | null) => account?.role === 'admin' || account?.role === 'maintainer';

/**
 * Revoke (motif dialog) and restore (confirm) of works or illustrations. `onChange` gets the new notice
 * (null once restored). A failure toasts and leaves everything as it was.
 */
export function useContentModeration(type: ContentType, onChange: (moderation: ContentModeration | null, id: string) => void) {
  const [target, setTarget] = useState<{ id: string; action: 'revoke' | 'restore' } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const say = (message: string) => {
    setToast(message);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), TOAST_MS);
  };
  const copy = COPY[type];

  const restore = async (id: string) => {
    setTarget(null);
    setBusyId(id);
    try {
      const res = await setContentStatus(type, id, { action: 'restore' });
      onChange(res.moderation, id);
      say(`${copy.restored}.`);
    } catch (err) {
      say(errorText(err));
    } finally {
      setBusyId(null);
    }
  };

  const element = (
    <>
      {target?.action === 'revoke' && (
        <RevokeDialog
          type={type}
          id={target.id}
          onClose={() => setTarget(null)}
          onDone={(moderation) => {
            setTarget(null);
            onChange(moderation, target.id);
            say(`${copy.revoked}.`);
          }}
          say={say}
        />
      )}
      {target?.action === 'restore' && (
        <ConfirmDialog
          title={`${copy.restore} ?`}
          message={copy.restoreIntro}
          confirmLabel={copy.restore}
          confirmIntent="success"
          onCancel={() => setTarget(null)}
          onConfirm={() => void restore(target.id)}
        />
      )}
      <Toast message={toast} />
    </>
  );

  return {
    revoke: (id: string) => setTarget({ id, action: 'revoke' }),
    restore: (id: string) => setTarget({ id, action: 'restore' }),
    busyId,
    element,
  };
}

function RevokeDialog({
  type,
  id,
  onClose,
  onDone,
  say,
}: {
  type: ContentType;
  id: string;
  onClose: () => void;
  onDone: (moderation: ContentModeration | null) => void;
  say: (message: string) => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [motif, setMotif] = useState('');
  const [needMotif, setNeedMotif] = useState(false);
  const [busy, setBusy] = useState(false);
  useModalDialog(dialogRef, onClose, busy);
  const copy = COPY[type];

  const submit = async () => {
    if (busy) return;
    if (!motif.trim()) return setNeedMotif(true);
    setNeedMotif(false);
    setBusy(true);
    try {
      onDone((await setContentStatus(type, id, { action: 'revoke', motif: motif.trim() })).moderation);
    } catch (err) {
      say(errorText(err)); // the dialog stays open with the motif: nothing changed
      setBusy(false);
    }
  };

  // Portalled: an ancestor with a filter or a transform would otherwise capture the fixed overlay (see ConfirmDialog).
  return createPortal(
    <>
      <div aria-hidden="true" onClick={() => !busy && onClose()} style={{ position: 'fixed', inset: 0, background: 'rgba(22, 19, 15, 0.65)', zIndex: 60 }} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="revoke-title"
        aria-busy={busy}
        style={{
          position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 61,
          width: 'min(480px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 32px)', display: 'flex', flexDirection: 'column',
          background: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--line)', borderRadius: 4,
        }}
      >
        <h3 id="revoke-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 14, letterSpacing: '.1em', textTransform: 'uppercase', padding: '16px 18px 10px', margin: 0 }}>
          {copy.revoke}
        </h3>
        <div style={{ overflowY: 'auto', padding: '0 18px 10px', fontSize: 14, lineHeight: 1.5 }}>
          <p style={{ margin: '0 0 10px' }}>{copy.intro}</p>
          <label htmlFor="revoke-motif" style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
            Motif de la révocation
          </label>
          <textarea
            id="revoke-motif"
            className="ep-input"
            rows={4}
            maxLength={CONTENT_MOTIF_MAX}
            value={motif}
            placeholder="Expliquez la raison de la révocation (règle enfreinte, signalement, etc.)"
            aria-invalid={needMotif}
            aria-describedby={needMotif ? 'revoke-motif-err' : undefined}
            onChange={(e) => setMotif(e.target.value)}
            style={{ width: '100%', resize: 'vertical' }}
          />
          {needMotif && (
            <p id="revoke-motif-err" role="alert" style={{ color: 'var(--red-text)', fontSize: 13, margin: '4px 0 0' }}>
              Indiquez le motif de la révocation.
            </p>
          )}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '10px 18px 16px', borderTop: '1px solid var(--line)' }}>
          {busy && (
            <span role="status" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginRight: 'auto', fontSize: 13, color: 'var(--muted)' }}>
              <Spinner /> Enregistrement en cours
            </span>
          )}
          <button type="button" className="ep-btn-secondary" disabled={busy} onClick={onClose} style={{ minHeight: 44, padding: '0 16px' }}>
            Annuler
          </button>
          <button type="button" className="ep-btn-danger" aria-disabled={busy} onClick={() => void submit()} style={{ minHeight: 44, padding: '0 16px' }}>
            {copy.hide}
          </button>
        </div>
      </div>
    </>,
    document.body,
  );
}

/** « Œuvre révoquée »: shown to the staff (with « Rétablir ») and to the creators, who keep reading their item. */
export function RevokedBanner({
  type,
  moderation,
  onRestore,
  busy = false,
}: {
  type: ContentType;
  moderation: ContentModeration;
  onRestore?: () => void;
  busy?: boolean;
}) {
  const copy = COPY[type];
  return (
    <div
      role="status"
      aria-label={copy.revoked}
      style={{ display: 'flex', alignItems: 'center', gap: 11, flexWrap: 'wrap', border: '1px solid var(--danger)', borderRadius: 4, padding: '11px 14px', background: 'var(--surface)', color: 'var(--ink)' }}
    >
      <WarningIcon size={18} style={{ color: 'var(--red-text)', flex: 'none' }} />
      <div style={{ flex: '1 1 220px', minWidth: 0, overflowWrap: 'anywhere' }}>
        <div style={{ fontSize: 14, color: 'var(--red-text)' }}>
          <Parts items={[copy.revoked, moderation.at && `le ${fmt(moderation.at)}`]} />
        </div>
        <div style={{ fontSize: 13, color: 'var(--muted)' }}>
          Invisible pour le public, non supprimée.{moderation.motif ? ` Motif : ${moderation.motif}` : ''}
        </div>
      </div>
      {onRestore && (
        <button
          type="button"
          className="ep-btn-compact ep-btn-compact--success"
          aria-disabled={busy}
          onClick={() => !busy && onRestore()}
          style={{ minHeight: 44, display: 'inline-flex', alignItems: 'center', gap: 6 }}
        >
          {busy && <Spinner />}
          Rétablir
        </button>
      )}
    </div>
  );
}
