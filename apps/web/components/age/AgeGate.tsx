'use client';

// DR-10 FE-3 — 18+ interstitial. Reuses Paywall.tsx's dialog scaffolding (absolute overlay,
// role="dialog" aria-modal aria-labelledby, Escape handling) plus a focus trap and initial focus
// on the title. Branches on the current viewer (useSession) — see plan.md FE-3 for the four cases.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSession } from '../../lib/session';
import { clearAge } from '../../lib/ageGate';
import * as api from '../../lib/api';
import OnBrandCheckbox from '../form/OnBrandCheckbox';

type Props = {
  onBack: () => void;
};

const bodyStyle: React.CSSProperties = {
  padding: 15,
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  fontSize: 12,
  lineHeight: 1.55,
  color: 'var(--muted)',
};
const footStyle: React.CSSProperties = {
  padding: '12px 15px',
  borderTop: '1px solid var(--line)',
  background: 'var(--surface2)',
  display: 'flex',
  flexWrap: 'wrap',
  gap: 7,
};
const btnStyle: React.CSSProperties = { flex: '1 1 auto', fontSize: 12, padding: 9, minHeight: 40 };

export default function AgeGate({ onBack }: Props) {
  const { account, refresh } = useSession();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const [remember, setRemember] = useState(false);
  const [birthdate, setBirthdate] = useState('');
  const [birthdateError, setBirthdateError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  // User-specified 2026-07-05: a true modal — the page behind must not scroll while the
  // interstitial is up. Restore whatever overflow value was already set on unmount/refusal.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  // Focus trap + Escape-to-back (mirrors Paywall.tsx's Escape handling, plus Tab wrapping since
  // this overlay isn't a native <dialog>).
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        onBack();
        return;
      }
      if (e.key !== 'Tab' || !dialogRef.current) return;
      const list = dialogRef.current.querySelectorAll<HTMLElement>('button, a[href], input');
      if (list.length === 0) return;
      const first = list[0]!;
      const last = list[list.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onBack]);

  function handleContinue() {
    clearAge(account, remember);
  }

  async function handleBirthdateSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!birthdate) {
      setBirthdateError('Date invalide');
      return;
    }
    setBirthdateError(null);
    setSubmitting(true);
    try {
      await api.updateMyBirthdate(birthdate);
      await refresh();
    } catch {
      setBirthdateError('Date invalide');
    } finally {
      setSubmitting(false);
    }
  }

  const isAdult = account?.isAdult;

  return (
    <div
      data-testid="age-gate-backdrop"
      style={{
        // User-specified 2026-07-05: fullscreen viewport-fixed backdrop (not just the page's own
        // content wrapper) so it can never be scrolled past, but stopping below the sticky navbar
        // (the redesign's 60px site header, border included) so
        // it never overlays the nav — and the underlying page is scroll-locked (see the
        // document.body.style.overflow effect above).
        position: 'fixed',
        top: 60,
        left: 0,
        right: 0,
        bottom: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        overflowY: 'auto',
        // Presentation update (user-specified 2026-07-05): the page now shows BLURRED behind this
        // overlay (see OeuvreClient/Reader/IllustrationClient) instead of a flat dark backdrop, so
        // the scrim is lightened to let it show through while the dialog box stays fully opaque.
        background: 'rgba(22,19,15,.45)', // a scrim over the blurred page, same in both themes
        zIndex: 50,
      }}
    >
      {/* P25 « modales globales » frame: 1px ink, Anton head over a 2px ink rule, grey footer with
          Retour / the primary action. The copy stays the existing one (the drawn text is a proposal). */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ep-age-gate-title"
        style={{
          background: 'var(--surface)',
          color: 'var(--ink)',
          border: '1px solid var(--ink)',
          borderRadius: 4,
          overflow: 'hidden',
          maxWidth: 380,
          width: '100%',
          textAlign: 'left',
        }}
      >
        <h2
          id="ep-age-gate-title"
          ref={titleRef}
          tabIndex={-1}
          style={{
            margin: 0,
            padding: '12px 15px',
            borderBottom: '2px solid var(--ink)',
            fontFamily: 'var(--font-display)',
            fontWeight: 400,
            fontSize: 14,
            lineHeight: 1.3,
            textTransform: 'uppercase',
            outline: 'none',
          }}
        >
          Contenu réservé aux adultes (18+)
        </h2>

        {account === null && (
          <>
            <div style={bodyStyle}>
              <p style={{ margin: 0 }}>
                Ce contenu est réservé aux personnes majeures. Confirmez votre âge pour continuer.
              </p>
              <p style={{ margin: 0, fontSize: 11, color: 'var(--muted2)' }}>
                Vous avez un compte ?{' '}
                <Link href="/connexion" style={{ color: 'var(--red-text)', fontWeight: 700 }}>
                  Se connecter
                </Link>
              </p>
            </div>
            <div style={footStyle}>
              <button type="button" onClick={onBack} className="ep-btn-secondary" style={btnStyle}>
                Retour
              </button>
              <button type="button" onClick={handleContinue} className="ep-btn-primary" style={btnStyle}>
                J&apos;ai 18 ans ou plus, continuer
              </button>
            </div>
          </>
        )}

        {account && isAdult === false && (
          <>
            <div style={bodyStyle}>
              <p style={{ margin: 0, fontWeight: 700, color: 'var(--ink)' }}>
                Ce contenu est réservé aux adultes.
              </p>
            </div>
            <div style={footStyle}>
              <button type="button" onClick={onBack} className="ep-btn-secondary" style={btnStyle}>
                Retour
              </button>
            </div>
          </>
        )}

        {account && isAdult === true && (
          <>
            <div style={bodyStyle}>
              <p style={{ margin: 0 }}>
                Ce contenu est réservé aux personnes majeures. Confirmez votre âge pour continuer.
              </p>
              <OnBrandCheckbox
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                label="Ne plus me demander"
              />
            </div>
            <div style={footStyle}>
              <button type="button" onClick={onBack} className="ep-btn-secondary" style={btnStyle}>
                Retour
              </button>
              <button type="button" onClick={handleContinue} className="ep-btn-primary" style={btnStyle}>
                J&apos;ai 18 ans ou plus, continuer
              </button>
            </div>
          </>
        )}

        {account && isAdult === null && (
          <form onSubmit={handleBirthdateSubmit}>
            <div style={bodyStyle}>
              <p style={{ margin: 0 }}>Indiquez votre date de naissance pour accéder à ce contenu.</p>
              <div>
                <label htmlFor="age-gate-birthdate" className="ep-label">
                  Date de naissance
                </label>
                <input
                  id="age-gate-birthdate"
                  name="birthdate"
                  type="date"
                  autoComplete="bday"
                  value={birthdate}
                  onChange={(e) => setBirthdate(e.target.value)}
                  aria-invalid={!!birthdateError}
                  aria-describedby={birthdateError ? 'age-gate-birthdate-error' : undefined}
                  className="ep-input"
                />
                {birthdateError && (
                  <span id="age-gate-birthdate-error" className="ep-error" role="alert">
                    {birthdateError}
                  </span>
                )}
              </div>
            </div>
            <div style={footStyle}>
              <button type="button" onClick={onBack} className="ep-btn-secondary" style={btnStyle}>
                Retour
              </button>
              <button type="submit" disabled={submitting} className="ep-btn-primary" style={btnStyle}>
                {submitting ? 'Vérification…' : 'Continuer'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
