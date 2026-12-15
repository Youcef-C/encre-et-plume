'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { EMAIL_NOT_VERIFIED, TWO_FACTOR_CHALLENGE_INVALID, TWO_FACTOR_INVALID_CODE } from '@encre-et-plume/shared';
import type { ApiError } from '@encre-et-plume/shared';
import { login, twoFactorVerify } from '../lib/api';
import { useSession } from '../lib/session';
import OnBrandCheckbox from './form/OnBrandCheckbox';
import AuthCard from './auth/AuthCard';

interface FieldErrors {
  email?: string;
  password?: string;
}

function validate(email: string, password: string): FieldErrors {
  const errors: FieldErrors = {};
  if (!email.trim()) {
    errors.email = 'E-mail requis';
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = 'E-mail invalide';
  }
  if (!password) errors.password = 'Mot de passe requis';
  return errors;
}

// Same-origin relative path only. Parsed the way the browser will (tabs/newlines are stripped by URL
// parsing, so "/\t/evil.com" would become "//evil.com"): any control char is refused, and the result
// must stay on our origin. Else home.
export function safeRedirect(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || /[\u0000-\u001f\u007f\\]/.test(raw)) return '/';
  try {
    const url = new URL(raw, window.location.origin);
    // Dot segments can leave "//host" behind ("/.//evil.com"): a protocol-relative result is refused.
    if (url.origin !== window.location.origin || /^[/\\]{2}/.test(url.pathname)) return '/';
    return url.pathname + url.search + url.hash;
  } catch {
    return '/';
  }
}

// `redirect` is the canonical param; `next` is what several route guards still send.
const redirectTarget = () => {
  const q = new URLSearchParams(window.location.search);
  return safeRedirect(q.get('redirect') ?? q.get('next'));
};

export default function LoginForm() {
  const router = useRouter();
  const { refresh } = useSession();

  // Step 1: credentials
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Step 2: 2FA
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [tfaCode, setTfaCode] = useState('');
  const [tfaError, setTfaError] = useState<string | null>(null);
  const [tfaLoading, setTfaLoading] = useState(false);
  const [useBackupCode, setUseBackupCode] = useState(false);

  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setServerError(null);

    const errors = validate(email, password);
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      if (errors.email) emailRef.current?.focus();
      else if (errors.password) passwordRef.current?.focus();
      return;
    }

    setFieldErrors({});
    setLoading(true);
    try {
      const res = await login({ email, password, rememberMe });
      if ('twoFactorRequired' in res) {
        // 2FA required: swap to code step
        setChallengeToken(res.challengeToken);
        setLoading(false);
        return;
      }
      await refresh();
      router.push(redirectTarget());
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.error === EMAIL_NOT_VERIFIED) {
        router.push(
          '/verifier-email/envoye?email=' +
            encodeURIComponent(email) +
            '&reason=login',
        );
      } else {
        setServerError(apiErr.message ?? 'Une erreur est survenue');
      }
    } finally {
      setLoading(false);
    }
  };

  const handle2FASubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!challengeToken) return;
    setTfaError(null);
    setTfaLoading(true);
    try {
      await twoFactorVerify({ challengeToken, code: tfaCode });
      await refresh();
      router.push(redirectTarget());
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.error === TWO_FACTOR_CHALLENGE_INVALID) {
        // Challenge expired — reset to step 1
        setChallengeToken(null);
        setTfaCode('');
        setUseBackupCode(false);
        setServerError(apiErr.message ?? 'Session expirée, reconnectez-vous.');
      } else if (apiErr.error === TWO_FACTOR_INVALID_CODE) {
        setTfaError('Code invalide.');
      } else {
        setTfaError(apiErr.message ?? 'Une erreur est survenue.');
      }
    } finally {
      setTfaLoading(false);
    }
  };

  // ── Step 2: 2FA code form (redesign P23 « Vérification en deux étapes ») ───
  // It REPLACES the credentials card when the account has two-factor authentication.
  if (challengeToken) {
    return (
      <AuthCard title="Vérification en deux étapes">
        <form onSubmit={(e) => void handle2FASubmit(e)} noValidate aria-label="Vérification 2FA" className="ep-auth-stack">
          <p className="ep-auth-text">
            {useBackupCode
              ? 'Entrez un de vos codes de secours.'
              : 'Entrez le code à six chiffres de votre application d’authentification.'}
          </p>

          <div className="ep-auth-field">
            <label htmlFor="tfa-code" className="ep-label">
              {useBackupCode ? 'Code de secours' : 'Code de vérification'}
            </label>
            <input
              id="tfa-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={tfaCode}
              onChange={(e) => setTfaCode(e.target.value)}
              className="ep-input"
              style={{ padding: 13, fontSize: 20, letterSpacing: '0.15em', fontFamily: 'var(--font-mono)' }}
              required
            />
          </div>

          {tfaError && (
            <div role="alert" aria-live="assertive" className="ep-auth-alert">
              {tfaError}
            </div>
          )}

          <button type="submit" disabled={tfaLoading || !tfaCode} className="ep-btn-primary ep-auth-submit">
            {tfaLoading ? 'Vérification…' : 'Vérifier'}
          </button>

          <div style={{ textAlign: 'center' }}>
            <button
              type="button"
              className="ep-auth-link"
              style={{ textDecoration: 'underline' }}
              onClick={() => {
                setUseBackupCode((prev) => !prev);
                setTfaCode('');
                setTfaError(null);
              }}
            >
              {useBackupCode ? 'Utiliser un code de vérification' : 'Utiliser un code de secours'}
            </button>
          </div>

          <div style={{ textAlign: 'center' }}>
            <button
              type="button"
              className="ep-auth-quiet"
              onClick={() => {
                setChallengeToken(null);
                setTfaCode('');
                setTfaError(null);
              }}
            >
              Annuler
            </button>
          </div>
        </form>
      </AuthCard>
    );
  }

  // ── Step 1: credentials form (redesign P23 « Se connecter ») ───────────────
  return (
    <AuthCard title="Se connecter">
      <form onSubmit={(e) => void handleSubmit(e)} noValidate aria-label="Formulaire de connexion" className="ep-auth-stack">
        {serverError && (
          <div role="alert" aria-live="assertive" className="ep-auth-alert">
            {serverError}
          </div>
        )}

        <div className="ep-auth-field">
          <label htmlFor="email" className="ep-label">
            E-mail
          </label>
          <input
            ref={emailRef}
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={!!fieldErrors.email}
            aria-describedby={fieldErrors.email ? 'email-error' : undefined}
            className="ep-input"
          />
          {fieldErrors.email && (
            <span id="email-error" className="ep-error" role="alert">
              {fieldErrors.email}
            </span>
          )}
        </div>

        <div className="ep-auth-field">
          <label htmlFor="password" className="ep-label">
            Mot de passe
          </label>
          <input
            ref={passwordRef}
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={!!fieldErrors.password}
            aria-describedby={fieldErrors.password ? 'password-error' : undefined}
            className="ep-input"
          />
          {fieldErrors.password && (
            <span id="password-error" className="ep-error" role="alert">
              {fieldErrors.password}
            </span>
          )}
        </div>

        <div style={{ textAlign: 'right' }}>
          <Link href="/mot-de-passe-oublie" className="ep-auth-link">
            Mot de passe oublié ?
          </Link>
        </div>

        <OnBrandCheckbox
          id="rememberMe"
          name="rememberMe"
          checked={rememberMe}
          onChange={(e) => setRememberMe(e.target.checked)}
          label="Se souvenir de moi"
          size={15}
          style={{ fontSize: 13 }}
        />

        <button type="submit" disabled={loading} className="ep-btn-primary ep-auth-submit">
          {loading ? 'Connexion…' : 'Se connecter'}
        </button>
      </form>
    </AuthCard>
  );
}
