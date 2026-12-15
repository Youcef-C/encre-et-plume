'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import type { ApiError } from '@encre-et-plume/shared';
import { resendVerificationEmail } from '../../../lib/api';
import AuthCard from '../../../components/auth/AuthCard';

type ResendStatus = 'idle' | 'pending' | 'sent' | 'rate-limited';

export default function EnvoyeClient() {
  const params = useSearchParams();
  const email = params.get('email') ?? '';
  const reason = params.get('reason');

  const [resend, setResend] = useState<ResendStatus>('idle');

  async function handleResend() {
    if (!email) return;
    setResend('pending');
    try {
      await resendVerificationEmail(email);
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

  // Redesign P23, short state « Vérifier son e-mail ».
  return (
    <AuthCard state title="Vérifier son e-mail">
      <p className="ep-auth-text">
        Nous avons envoyé un lien à <strong style={{ color: 'var(--ink)' }}>{email}</strong>. Le lien expire dans 24 h.
      </p>

      {reason === 'login' && (
        <p className="ep-auth-text" style={{ color: 'var(--ink)', fontWeight: 700 }}>
          Confirmez votre e-mail pour continuer.
        </p>
      )}

      <div role="status" aria-live="polite" className="ep-auth-stack">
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
        {(resend === 'idle' || resend === 'pending') && (
          <button onClick={handleResend} disabled={resend === 'pending' || !email} className="ep-btn-primary ep-auth-submit">
            Renvoyer le lien
          </button>
        )}
      </div>

      <div style={{ textAlign: 'center' }}>
        <Link href="/connexion" className="ep-auth-quiet">
          Retour à la connexion
        </Link>
      </div>
    </AuthCard>
  );
}
