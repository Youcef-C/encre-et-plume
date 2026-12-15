'use client';

// F-14: Account deletion confirmation modal.
// Focus-trapped, requires typing "SUPPRIMER" + password before enabling submit.
// On success: clears session + redirects to /compte-supprime.

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useScrollLock } from '../lib/useScrollLock';
import { useRouter } from 'next/navigation';
import { useSession } from '../lib/session';
import { deleteAccount, getPayoutBalance } from '../lib/api';
import { formatCentsAmount } from '../lib/work';
import { ERASED_BALANCE_HOLD_MONTHS, type ApiError } from '@encre-et-plume/shared';
import { XIcon } from './icons';

const CONFIRM_WORD = 'SUPPRIMER';
/** A balance read that hangs stops holding « Confirmer » back: the rule is stated without an amount. */
export const BALANCE_READ_TIMEOUT_MS = 8000;

// Reuse the same focus-trap pattern as CguReconsentModal
function focusTrap(e: React.KeyboardEvent, dialogRef: React.RefObject<HTMLDivElement | null>) {
  if (e.key !== 'Tab' || !dialogRef.current) return;
  const focusable = Array.from(
    dialogRef.current.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  );
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (e.shiftKey) {
    if (document.activeElement === first) {
      e.preventDefault();
      last.focus();
    }
  } else {
    if (document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
}

export default function SupprimerCompteModal() {
  const { logout } = useSession();
  const router = useRouter();

  const [open, setOpen] = useState(false);
  useScrollLock(open);
  const [confirmWord, setConfirmWord] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // MR-6 × F-14 (owner 2026-12-15): what is still owed is told before the confirmation. undefined = loading, null = unreadable.
  const [owedCents, setOwedCents] = useState<number | null | undefined>(undefined);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const firstInputRef = useRef<HTMLInputElement>(null);

  const canSubmit = confirmWord === CONFIRM_WORD && password.length > 0 && owedCents !== undefined;

  // Focus first input when modal opens
  useEffect(() => {
    if (open) {
      firstInputRef.current?.focus();
    }
  }, [open]);

  // The unpaid balance (available + « en attente »), read at each opening; a failed or hung read still tells the rule.
  useEffect(() => {
    if (!open) return;
    let live = true;
    setOwedCents(undefined);
    const giveUp = setTimeout(() => live && setOwedCents((v) => (v === undefined ? null : v)), BALANCE_READ_TIMEOUT_MS);
    getPayoutBalance()
      .then((b) => live && setOwedCents(b.availableCents + b.pendingCents))
      .catch(() => live && setOwedCents(null))
      .finally(() => clearTimeout(giveUp));
    return () => {
      live = false;
      clearTimeout(giveUp);
    };
  }, [open]);

  const handleClose = () => {
    if (submitting) return;
    setOpen(false);
    setConfirmWord('');
    setPassword('');
    setError(null);
    // Return focus to trigger
    triggerRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      handleClose();
      return;
    }
    focusTrap(e, dialogRef);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await deleteAccount(password);
      // Hard navigation, no client logout(): the API already cleared the session cookie,
      // and any client-state change re-renders /parametres whose auth guard races the
      // router toward /connexion. A full page load tears React down — no race possible.
      window.location.assign('/compte-supprime');
    } catch (err) {
      const apiErr = err as ApiError;
      setError(apiErr.message ?? 'Une erreur est survenue. Veuillez réessayer.');
      setSubmitting(false);
    }
  };

  return (
    <>
      {/* Trigger button — destructive: the danger outline (fills solid on hover). */}
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(true)}
        className="ep-btn-danger-outline"
        style={{ fontSize: 12, padding: '10px 15px' }}
      >
        Supprimer mon compte
      </button>

      {open && (
        <>
          {/* Overlay */}
          <div
            aria-hidden="true"
            onClick={handleClose}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(22, 19, 15, 0.65)',
              zIndex: 60,
            }}
          />

          {/* Modal */}
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-account-title"
            onKeyDown={handleKeyDown}
            style={{
              position: 'fixed',
              top: '50%',
              left: '50%',
              transform: 'translate(-50%, -50%)',
              zIndex: 61,
              width: 'min(420px, calc(100vw - 32px))',
              maxHeight: 'calc(100dvh - 48px)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              background: 'var(--surface)',
              border: '1px solid var(--red)',
              borderRadius: 4,
            }}
          >
            {/* P10 redesign: red 1px frame, small Anton title + ✕, pinned grey footer. */}
            <div style={{ flex: 'none', padding: '11px 14px', borderBottom: '1px solid var(--line)', display: 'flex', alignItems: 'center' }}>
              <h2
                id="delete-account-title"
                style={{
                  fontFamily: 'var(--font-display)',
                  fontWeight: 400,
                  fontSize: 11,
                  letterSpacing: '.14em',
                  textTransform: 'uppercase',
                  margin: 0,
                  color: 'var(--red-text)',
                }}
              >
                Supprimer mon compte
              </h2>
              <button
                type="button"
                aria-label="Fermer"
                onClick={handleClose}
                disabled={submitting}
                style={{ marginLeft: 'auto', display: 'flex', padding: 4, border: 0, background: 'none', color: 'var(--muted2)', cursor: 'pointer' }}
              >
                <XIcon size={14} />
              </button>
            </div>

            {/* Flex form: consequences + fields scroll, the action buttons stay pinned. */}
            <form onSubmit={(e) => void handleSubmit(e)} noValidate style={{ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0 }}>
              <div style={{ flex: '1 1 auto', overflowY: 'auto', padding: '13px 14px', fontSize: 12, lineHeight: 1.55, color: 'var(--muted)' }}>
              {/* Consequences — screen-reader readable list */}
              <p style={{ color: 'var(--ink)', margin: '0 0 6px', fontWeight: 700 }}>
                Conséquences irrévocables :
              </p>
              <ul
                style={{
                  margin: '0 0 14px 18px',
                  padding: 0,
                }}
              >
                <li>Profil supprimé</li>
                <li>Œuvres et contributions anonymisées ou retirées</li>
                <li>Abonnements arrêtés</li>
                <li>Données de paiement conservées le temps légal</li>
              </ul>

              {/* MR-6 × F-14: an unpaid balance, told before the confirmation (CGU article 12). */}
              {(owedCents === null || (owedCents ?? 0) > 0) && (
                <p role="note" style={{ margin: '0 0 14px', padding: '9px 11px', border: '1px solid var(--line)', borderRadius: 4, color: 'var(--ink)' }}>
                  {typeof owedCents === 'number' ? (
                    <>
                      <b>Revenus non versés : {formatCentsAmount(owedCents)} €.</b> Retirez-les avant de supprimer votre compte, depuis{' '}
                    </>
                  ) : (
                    <>Si des revenus vous sont encore dus, retirez-les avant de supprimer votre compte, depuis </>
                  )}
                  <Link href="/revenus/versements">Revenus, onglet Versements</Link>. Sinon, ce qui ne peut pas vous être versé
                  reste dû pendant {ERASED_BALANCE_HOLD_MONTHS} mois, puis revient à la plateforme.
                </p>
              )}

              {/* Confirmation word */}
              <div style={{ marginBottom: 12 }}>
                <label
                  htmlFor="delete-confirm-word"
                  className="ep-label"
                >
                  Tapez « SUPPRIMER » pour confirmer
                </label>
                <input
                  ref={firstInputRef}
                  id="delete-confirm-word"
                  type="text"
                  value={confirmWord}
                  onChange={(e) => setConfirmWord(e.target.value)}
                  className="ep-input"
                  autoComplete="off"
                  spellCheck={false}
                  aria-describedby={error ? 'delete-error' : undefined}
                  aria-invalid={confirmWord.length > 0 && confirmWord !== CONFIRM_WORD ? 'true' : undefined}
                />
              </div>

              {/* Password */}
              <div style={{ marginBottom: 4 }}>
                <label htmlFor="delete-password" className="ep-label">
                  Mot de passe
                </label>
                <input
                  id="delete-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="ep-input"
                  autoComplete="current-password"
                  aria-describedby={error ? 'delete-error' : undefined}
                />
              </div>

              {/* Error */}
              {error && (
                <p
                  id="delete-error"
                  role="alert"
                  className="ep-error"
                  style={{ marginBottom: 14 }}
                >
                  {error}
                </p>
              )}
              </div>

              {/* Actions */}
              <div style={{ flex: 'none', display: 'flex', gap: 7, flexWrap: 'wrap', padding: '11px 14px', borderTop: '1px solid var(--line)', background: 'var(--surface2)' }}>
                <button
                  type="button"
                  className="ep-btn-secondary"
                  onClick={handleClose}
                  disabled={submitting}
                  style={{ flex: 1, fontSize: 12, padding: 9, minHeight: 40 }}
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  className="ep-btn-danger"
                  disabled={!canSubmit || submitting}
                  style={{ flex: 1, fontSize: 12, padding: 9, minHeight: 40 }}
                >
                  {submitting ? 'Suppression en cours…' : 'Confirmer la suppression'}
                </button>
              </div>
            </form>
          </div>
        </>
      )}
    </>
  );
}
