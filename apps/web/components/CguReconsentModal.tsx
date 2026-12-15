'use client';

// F-13: Re-consent modal — shown when account.needsCguReconsent is true.
// Dismissible only by accepting (blocking prompt per story spec).
// Focus-trapped: this one IS a blocking modal (aria-modal="true").

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSession } from '../lib/session';
import { getLegalDocument, recordConsent } from '../lib/api';

export default function CguReconsentModal() {
  const { account, refresh } = useSession();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const acceptBtnRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const open = account?.needsCguReconsent === true;

  // Focus the accept button when modal opens
  useEffect(() => {
    if (open) {
      acceptBtnRef.current?.focus();
    }
  }, [open]);

  // Minimal focus trap: cycle between all focusable children
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || !dialogRef.current) return;
    const focusable = Array.from(
      dialogRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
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
  };

  const handleAccept = async () => {
    setLoading(true);
    setError(null);
    try {
      const doc = await getLegalDocument('cgu');
      await recordConsent({ document: 'cgu', version: doc.version });
      await refresh();
    } catch {
      setError('Une erreur est survenue. Veuillez réessayer.');
    } finally {
      setLoading(false);
    }
  };

  if (!open) return null;

  return (
    <>
      {/* Overlay */}
      <div
        aria-hidden="true"
        style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(22, 19, 15, 0.65)',
          zIndex: 60,
        }}
      />

      {/* Modal — P25 « modales globales » frame: 1px ink, Anton head over a 2px ink rule, grey footer.
          Blocking by design: the drawn « Plus tard » is not offered (accept is the only way out). */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgu-reconsent-title"
        onKeyDown={handleKeyDown}
        style={{
          position: 'fixed',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
          zIndex: 61,
          width: 'min(400px, calc(100vw - 32px))',
          maxHeight: 'calc(100dvh - 48px)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          background: 'var(--surface)',
          color: 'var(--ink)',
          border: '1px solid var(--ink)',
          borderRadius: 4,
        }}
      >
        <h2
          id="cgu-reconsent-title"
          style={{
            flex: 'none',
            margin: 0,
            padding: '12px 15px',
            borderBottom: '2px solid var(--ink)',
            fontFamily: 'var(--font-display)',
            fontWeight: 400,
            fontSize: 14,
            lineHeight: 1.3,
            textTransform: 'uppercase',
          }}
        >
          Mise à jour de nos conditions
        </h2>

        <div
          style={{
            flex: '1 1 auto',
            overflowY: 'auto',
            padding: 15,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            fontSize: 12,
            lineHeight: 1.55,
            color: 'var(--muted)',
          }}
        >
          <p style={{ margin: 0 }}>
            Nos{' '}
            <Link href="/cgu" target="_blank" rel="noopener" style={{ color: 'var(--red-text)', fontWeight: 700 }}>
              Conditions générales d&apos;utilisation
            </Link>{' '}
            (dont la{' '}
            {/* One acceptance covers both — the Charte is an integral part of the CGU. */}
            <Link href="/charte" target="_blank" rel="noopener" style={{ color: 'var(--red-text)', fontWeight: 700 }}>
              Charte de la communauté
            </Link>
            ) ont été mises à jour.
          </p>
          <p style={{ margin: 0, fontWeight: 700, color: 'var(--ink)' }}>
            Veuillez les accepter pour continuer à utiliser Encre &amp; Plume.
          </p>
          {error && (
            <p role="alert" style={{ margin: 0, color: 'var(--red-text)', fontWeight: 700 }}>
              {error}
            </p>
          )}
        </div>

        <div
          style={{
            flex: 'none',
            display: 'flex',
            padding: '12px 15px',
            borderTop: '1px solid var(--line)',
            background: 'var(--surface2)',
          }}
        >
          <button
            ref={acceptBtnRef}
            onClick={handleAccept}
            disabled={loading}
            className="ep-btn-primary"
            style={{ flex: 1, fontSize: 12, padding: 9, minHeight: 40 }}
          >
            {loading ? 'Enregistrement…' : "J'accepte"}
          </button>
        </div>
      </div>
    </>
  );
}
