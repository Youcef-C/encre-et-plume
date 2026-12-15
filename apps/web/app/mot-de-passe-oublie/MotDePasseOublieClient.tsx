'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import type { ApiError } from '@encre-et-plume/shared';
import { requestPasswordReset } from '../../lib/api';
import AuthCard from '../../components/auth/AuthCard';

type FormState = 'idle' | 'submitting' | 'sent' | 'rate-limited';

export default function MotDePasseOublieClient() {
  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState<string | null>(null);
  const [formState, setFormState] = useState<FormState>('idle');
  const emailRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) {
      setEmailError('E-mail requis');
      emailRef.current?.focus();
      return;
    }
    setEmailError(null);
    setFormState('submitting');
    try {
      await requestPasswordReset({ email });
      setFormState('sent');
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr?.error === 'RATE_LIMITED' || apiErr?.statusCode === 429) {
        setFormState('rate-limited');
      } else {
        // Any other error: still show the non-enumerating confirmation (AC-F2)
        setFormState('sent');
      }
    }
  };

  const backLink = (
    <div style={{ textAlign: 'center' }}>
      <Link href="/connexion" className="ep-auth-quiet">
        Retour à la connexion
      </Link>
    </div>
  );

  // Redesign P23, short state « Mot de passe oublié ».
  if (formState === 'sent' || formState === 'rate-limited') {
    return (
      <AuthCard state title="Mot de passe oublié">
        <div role="status" aria-live="polite" className="ep-auth-stack">
          {formState === 'sent' ? (
            <p className="ep-auth-text">Si un compte existe pour cette adresse, un e-mail de réinitialisation a été envoyé.</p>
          ) : (
            <p className="ep-auth-alert" style={{ margin: 0 }}>
              Trop de tentatives. Réessayez plus tard.
            </p>
          )}
          {backLink}
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard state title="Mot de passe oublié">
      <p className="ep-auth-text">Entrez votre e-mail, nous envoyons un lien valable une heure.</p>
      <form onSubmit={handleSubmit} noValidate className="ep-auth-stack">
        <div className="ep-auth-field">
          <label htmlFor="reset-email" className="ep-label">
            E-mail
          </label>
          <input
            ref={emailRef}
            id="reset-email"
            name="email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={!!emailError}
            aria-describedby={emailError ? 'reset-email-error' : undefined}
            className="ep-input"
          />
          {emailError && (
            <span id="reset-email-error" className="ep-error" role="alert">
              {emailError}
            </span>
          )}
        </div>
        <button type="submit" disabled={formState === 'submitting'} className="ep-btn-primary ep-auth-submit">
          {formState === 'submitting' ? 'Envoi…' : 'Envoyer le lien'}
        </button>
      </form>
      {backLink}
    </AuthCard>
  );
}
