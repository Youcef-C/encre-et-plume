'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useSearchParams } from 'next/navigation';
import type { ApiError } from '@encre-et-plume/shared';
import { PASSWORD_RESET_TOKEN_INVALID, PASSWORD_RESET_TOKEN_EXPIRED } from '@encre-et-plume/shared';
import { confirmPasswordReset } from '../../lib/api';
import AuthCard from '../../components/auth/AuthCard';

interface FieldErrors {
  newPassword?: string;
  confirmPassword?: string;
}

type PageState = 'idle' | 'submitting' | 'success' | 'error';

function validate(newPassword: string, confirmPassword: string): FieldErrors {
  const errors: FieldErrors = {};
  if (!newPassword) {
    errors.newPassword = 'Mot de passe requis';
  } else if (newPassword.length < 8) {
    errors.newPassword = 'Le mot de passe doit contenir au moins 8 caractères';
  }
  // Only check confirm if newPassword itself is valid
  if (!errors.newPassword && confirmPassword !== newPassword) {
    errors.confirmPassword = 'Les mots de passe ne correspondent pas';
  }
  return errors;
}

export default function ReinitialiserMotDePasseClient() {
  const router = useRouter();
  const params = useSearchParams();
  const token = params.get('token');

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  // No token → immediately error; token present → idle form
  const [pageState, setPageState] = useState<PageState>(token ? 'idle' : 'error');

  const newPasswordRef = useRef<HTMLInputElement>(null);
  const confirmPasswordRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;

    const errors = validate(newPassword, confirmPassword);
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      if (errors.newPassword) newPasswordRef.current?.focus();
      else if (errors.confirmPassword) confirmPasswordRef.current?.focus();
      return;
    }

    setFieldErrors({});
    setPageState('submitting');
    try {
      await confirmPasswordReset({ token, newPassword });
      setPageState('success');
      // Redirect to login after a brief moment so the user reads the message (AC-F3)
      setTimeout(() => router.push('/connexion'), 2000);
    } catch (err) {
      const apiErr = err as ApiError;
      // Both INVALID and EXPIRED map to the same UI copy per the spec
      if (
        apiErr?.error === PASSWORD_RESET_TOKEN_INVALID ||
        apiErr?.error === PASSWORD_RESET_TOKEN_EXPIRED
      ) {
        setPageState('error');
      } else {
        setPageState('error');
      }
    }
  };

  // Redesign P23, short state « Réinitialiser le mot de passe » (the expired/invalid link and the
  // success message reuse the same card).
  if (pageState === 'error') {
    return (
      <AuthCard state title="Réinitialiser le mot de passe">
        <div role="status" aria-live="polite" className="ep-auth-stack">
          <p className="ep-auth-text" style={{ color: 'var(--red-text)', fontWeight: 700 }}>
            Lien invalide ou expiré.
          </p>
          <p className="ep-auth-text">Ce lien de réinitialisation n&apos;est plus valide ou a déjà été utilisé.</p>
          <Link href="/mot-de-passe-oublie" className="ep-btn-primary ep-auth-submit">
            Demander un nouveau lien
          </Link>
        </div>
      </AuthCard>
    );
  }

  if (pageState === 'success') {
    return (
      <AuthCard state title="Mot de passe mis à jour">
        <div role="status" aria-live="polite" className="ep-auth-stack">
          <p className="ep-auth-text">Mot de passe mis à jour. Reconnectez-vous.</p>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard state title="Réinitialiser le mot de passe">
      {/* The redesign's « Vous serez reconnecté·e ensuite » is adapted: the flow sends you to the
          sign-in page, it does not sign you back in. */}
      <p className="ep-auth-text">Choisissez un nouveau mot de passe, puis reconnectez-vous.</p>
      <form onSubmit={handleSubmit} noValidate className="ep-auth-stack">
        <div className="ep-auth-field">
          <label htmlFor="new-password" className="ep-label">
            Nouveau mot de passe
          </label>
          <input
            ref={newPasswordRef}
            id="new-password"
            name="newPassword"
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            aria-invalid={!!fieldErrors.newPassword}
            aria-describedby={fieldErrors.newPassword ? 'new-password-error' : undefined}
            className="ep-input"
          />
          {fieldErrors.newPassword && (
            <span id="new-password-error" className="ep-error" role="alert">
              {fieldErrors.newPassword}
            </span>
          )}
        </div>

        <div className="ep-auth-field">
          <label htmlFor="confirm-password" className="ep-label">
            Confirmer le mot de passe
          </label>
          <input
            ref={confirmPasswordRef}
            id="confirm-password"
            name="confirmPassword"
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            aria-invalid={!!fieldErrors.confirmPassword}
            aria-describedby={fieldErrors.confirmPassword ? 'confirm-password-error' : undefined}
            className="ep-input"
          />
          {fieldErrors.confirmPassword && (
            <span id="confirm-password-error" className="ep-error" role="alert">
              {fieldErrors.confirmPassword}
            </span>
          )}
        </div>

        <button type="submit" disabled={pageState === 'submitting'} className="ep-btn-primary ep-auth-submit">
          {pageState === 'submitting' ? 'Enregistrement…' : 'Enregistrer'}
        </button>
      </form>
    </AuthCard>
  );
}
