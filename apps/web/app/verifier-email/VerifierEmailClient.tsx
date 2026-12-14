'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useSession } from '../../lib/session';
import { confirmEmail, resendVerificationEmail } from '../../lib/api';
import AuthCard from '../../components/auth/AuthCard';
import { POST_VERIFICATION_REDIRECT } from '@encre-et-plume/shared';
import type { ApiError } from '@encre-et-plume/shared';

type PageState = 'loading' | 'success' | 'error';
type ResendStatus = 'idle' | 'pending' | 'sent' | 'rate-limited';

export default function VerifierEmailClient() {
  const params = useSearchParams();
  const token = params.get('token');
  const { refresh } = useSession();
  const router = useRouter();

  const [state, setState] = useState<PageState>('loading');
  const [resend, setResend] = useState<ResendStatus>('idle');
  const [resendEmail, setResendEmail] = useState('');
  // used to populate the email input from the session if available
  const hasRedirected = useRef(false);

  useEffect(() => {
    if (!token) {
      setState('error');
      return;
    }
    confirmEmail(token)
      .then(async () => {
        await refresh();
        setState('success');
        // Announce BEFORE redirecting (US: "the redirect is announced before it happens"):
        // hold the success message ~1.5s so it is actually readable/announced, then leave.
        if (!hasRedirected.current) {
          hasRedirected.current = true;
          setTimeout(() => router.replace(POST_VERIFICATION_REDIRECT), 1500);
        }
      })
      .catch(() => setState('error'));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  async function handleResend() {
    if (!resendEmail.trim()) return;
    setResend('pending');
    try {
      await resendVerificationEmail(resendEmail.trim());
      setResend('sent');
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr?.error === 'RATE_LIMITED' || apiErr?.statusCode === 429) {
        setResend('rate-limited');
      } else {
        setResend('idle');
      }
    }
  }

  // Redesign P23, short state « Vérifier son e-mail » — the token landing (checking / verified /
  // expired link + resend) reuses that card.
  return (
    <AuthCard state title="Vérifier son e-mail">
      {state === 'loading' && <p className="ep-auth-text">Vérification en cours…</p>}

      {state === 'success' && (
        <div role="status" aria-live="polite" className="ep-auth-stack">
          <p className="ep-auth-text" style={{ color: 'var(--ink)', fontWeight: 700 }}>
            Adresse e-mail vérifiée !
          </p>
          <p className="ep-auth-text">Vous allez être redirigé(e)…</p>
        </div>
      )}

      {state === 'error' && (
        <div role="status" aria-live="polite" className="ep-auth-stack">
          <p className="ep-auth-text" style={{ color: 'var(--red-text)', fontWeight: 700 }}>
            Lien invalide ou expiré.
          </p>
          <p className="ep-auth-text">Ce lien de vérification n&apos;est plus valide ou a déjà été utilisé.</p>

          {resend === 'sent' && (
            <p className="ep-auth-text" style={{ color: 'var(--ink)', fontWeight: 700 }}>
              E-mail envoyé.
            </p>
          )}
          {resend === 'rate-limited' && (
            <p className="ep-auth-text" style={{ color: 'var(--ink)', fontWeight: 700 }}>
              Veuillez patienter avant de renvoyer l&apos;e-mail.
            </p>
          )}

          {resend !== 'sent' && resend !== 'rate-limited' && (
            <>
              <div className="ep-auth-field">
                <label htmlFor="resend-email" className="ep-label">
                  E-mail
                </label>
                <input
                  id="resend-email"
                  type="email"
                  autoComplete="email"
                  value={resendEmail}
                  onChange={(e) => setResendEmail(e.target.value)}
                  className="ep-input"
                />
              </div>
              <button
                onClick={handleResend}
                disabled={resend === 'pending' || !resendEmail.trim()}
                className="ep-btn-primary ep-auth-submit"
              >
                Renvoyer le lien
              </button>
            </>
          )}
        </div>
      )}
    </AuthCard>
  );
}
