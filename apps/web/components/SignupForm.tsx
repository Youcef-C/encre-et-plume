'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ApiError } from '@encre-et-plume/shared';
import { isOldEnoughToSignUp, isPlausibleBirthdate } from '@encre-et-plume/shared';
import { signup } from '../lib/api';
import OnBrandCheckbox from './form/OnBrandCheckbox';
import AuthCard from './auth/AuthCard';

interface FieldErrors {
  displayName?: string;
  email?: string;
  username?: string;
  password?: string;
  confirmPassword?: string;
  birthdate?: string;
}

const USERNAME_RE = /^[a-z0-9-]{3,30}$/;

// Same slugify rules as the API's SlugService (NFD diacritics-strip → lowercase → hyphenate).
function slugify(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

// French client-side validation (mirrors server rules)
function validate(
  displayName: string,
  email: string,
  username: string,
  password: string,
  confirmPassword: string,
  birthdate: string,
): FieldErrors {
  const errors: FieldErrors = {};
  if (!displayName.trim()) errors.displayName = 'Le nom est requis';
  if (!email.trim()) {
    errors.email = 'E-mail requis';
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = 'E-mail invalide';
  }
  if (username && !USERNAME_RE.test(username)) {
    errors.username =
      "Nom d'utilisateur invalide : 3 à 30 caractères (lettres minuscules, chiffres, tirets)";
  }
  if (!password) {
    errors.password = 'Mot de passe requis';
  } else if (password.length < 8) {
    errors.password = 'Minimum 8 caractères';
  }
  if (password && confirmPassword !== password) {
    errors.confirmPassword = 'Les mots de passe ne correspondent pas.';
  }
  // DR-10: required, plausible (not future, not > 120 years ago) — mirrors the server rule
  // (packages/shared/src/age.ts) so client and server never disagree.
  if (!birthdate || !isPlausibleBirthdate(birthdate)) {
    errors.birthdate = 'Date invalide';
    // CGU art. 4 — 15 ans minimum. Message distinct de « Date invalide » : la date est correcte, c'est
    // l'inscription qui n'est pas ouverte. Même règle partagée que le serveur, qui revalide (le
    // contrôle client est un confort, jamais la barrière).
  } else if (!isOldEnoughToSignUp(birthdate)) {
    errors.birthdate = 'Vous devez avoir au moins 15 ans pour créer un compte';
  }
  return errors;
}

export default function SignupForm() {
  const router = useRouter();

  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  // Once the user edits the handle manually, stop suggesting it from the display name.
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  // DR-10: required "Date de naissance" field
  const [birthdate, setBirthdate] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // F-13: CGU consent checkbox
  const [acceptedCgu, setAcceptedCgu] = useState(false);
  const [cguError, setCguError] = useState<string | null>(null);

  // Refs for focus management on error (FE-7)
  const displayNameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmPasswordRef = useRef<HTMLInputElement>(null);
  const birthdateRef = useRef<HTMLInputElement>(null);

  const fieldRefs = {
    displayName: displayNameRef,
    email: emailRef,
    username: usernameRef,
    password: passwordRef,
    confirmPassword: confirmPasswordRef,
    birthdate: birthdateRef,
  };

  const handleDisplayNameChange = (value: string) => {
    setDisplayName(value);
    if (!usernameTouched) setUsername(slugify(value));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setServerError(null);

    // F-13: defensive guard (button is disabled when unchecked, but Enter key can bypass)
    if (!acceptedCgu) {
      setCguError('Vous devez accepter les conditions pour créer un compte.');
      return;
    }
    setCguError(null);

    const errors = validate(displayName, email, username, password, confirmPassword, birthdate);
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      // Move focus to first invalid field (FE-7)
      const firstKey = (Object.keys(errors) as (keyof FieldErrors)[])[0];
      if (firstKey) fieldRefs[firstKey].current?.focus();
      return;
    }

    setFieldErrors({});
    setLoading(true);
    try {
      // Only the password is sent — the confirmation is a client-side check.
      // signup returns SignupResponse (no session) — route to the link-sent page.
      await signup({
        displayName,
        email,
        password,
        ...(username ? { username } : {}),
        birthdate,
        acceptCgu: true,
      });
      router.push('/verifier-email/envoye?email=' + encodeURIComponent(email));
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.error === 'USERNAME_TAKEN') {
        setFieldErrors({ username: apiErr.message });
        usernameRef.current?.focus();
      } else {
        setServerError(apiErr.message ?? 'Une erreur est survenue');
      }
    } finally {
      setLoading(false);
    }
  };

  // Redesign P23 « Créer un compte »: Nom affiché · Identifiant · E-mail · Mot de passe · Confirmer ·
  // Date de naissance · consent · « Créer mon compte ». Induced deviation: the redesign draws the
  // identifiant as « attribué · non modifiable »; F-1 requires it EDITABLE (pre-suggested from the
  // name), so it stays an input with the « @ » prefix and the « Formé depuis votre nom affiché. » hint.
  const field = (
    id: keyof FieldErrors,
    labelText: React.ReactNode,
    input: React.ReactNode,
    hint?: React.ReactNode,
  ) => (
    <div className="ep-auth-field">
      <label htmlFor={id} className="ep-label">
        {labelText}
      </label>
      {input}
      {hint}
      {fieldErrors[id] && (
        <span id={`${id}-error`} className="ep-error" role="alert">
          {fieldErrors[id]}
        </span>
      )}
    </div>
  );
  const a11y = (id: keyof FieldErrors) => ({
    'aria-invalid': !!fieldErrors[id],
    'aria-describedby': fieldErrors[id] ? `${id}-error` : undefined,
  });

  return (
    <AuthCard title="Créer un compte">
      <form onSubmit={handleSubmit} noValidate aria-label="Formulaire d'inscription" className="ep-auth-stack">
        {serverError && (
          <div role="alert" aria-live="assertive" className="ep-auth-alert">
            {serverError}
          </div>
        )}

        {field(
          'displayName',
          'Nom affiché',
          <input
            ref={displayNameRef}
            id="displayName"
            name="displayName"
            type="text"
            autoComplete="name"
            value={displayName}
            onChange={(e) => handleDisplayNameChange(e.target.value)}
            {...a11y('displayName')}
            className="ep-input"
          />,
        )}

        {field(
          'username',
          'Identifiant',
          <div style={{ position: 'relative' }}>
            <span
              aria-hidden="true"
              style={{ position: 'absolute', left: 13, top: '50%', transform: 'translateY(-50%)', fontSize: 13, color: 'var(--muted2)', pointerEvents: 'none' }}
            >
              @
            </span>
            <input
              ref={usernameRef}
              id="username"
              name="username"
              type="text"
              autoComplete="username"
              spellCheck={false}
              value={username}
              onChange={(e) => {
                setUsernameTouched(true);
                setUsername(e.target.value);
              }}
              {...a11y('username')}
              className="ep-input"
              style={{ paddingLeft: 27 }}
            />
          </div>,
          <span style={{ fontSize: 11, color: 'var(--muted2)', lineHeight: 1.45, marginTop: -5 }}>Formé depuis votre nom affiché.</span>,
        )}

        {field(
          'email',
          'E-mail',
          <input
            ref={emailRef}
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            {...a11y('email')}
            className="ep-input"
          />,
        )}

        {field(
          'password',
          'Mot de passe',
          <input
            ref={passwordRef}
            id="password"
            name="password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            {...a11y('password')}
            className="ep-input"
          />,
        )}

        {/* Client-side check only, never sent. */}
        {field(
          'confirmPassword',
          'Confirmer le mot de passe',
          <input
            ref={confirmPasswordRef}
            id="confirmPassword"
            name="confirmPassword"
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            {...a11y('confirmPassword')}
            className="ep-input"
          />,
        )}

        {/* DR-10: required — the native date input covers accessible French date entry
            (ponytail: platform-first, no picker library). */}
        {field(
          'birthdate',
          'Date de naissance',
          <input
            ref={birthdateRef}
            id="birthdate"
            name="birthdate"
            type="date"
            autoComplete="bday"
            value={birthdate}
            onChange={(e) => setBirthdate(e.target.value)}
            {...a11y('birthdate')}
            className="ep-input"
          />,
        )}

        {/* F-13: CGU consent — one consent covers both: the CGU declare the charte an integral part. */}
        <div>
          <OnBrandCheckbox
            id="acceptCgu"
            name="acceptCgu"
            checked={acceptedCgu}
            onChange={(e) => {
              setAcceptedCgu(e.target.checked);
              if (e.target.checked) setCguError(null);
            }}
            aria-describedby={cguError ? 'acceptCgu-error' : undefined}
            size={15}
            style={{ alignItems: 'flex-start', fontSize: 12, lineHeight: 1.5 }}
            label={
              <span>
                J&apos;accepte les{' '}
                <a href="/cgu" target="_blank" rel="noopener noreferrer" style={consentLink}>
                  CGU
                </a>
                , la{' '}
                <a href="/charte" target="_blank" rel="noopener noreferrer" style={consentLink}>
                  charte
                </a>{' '}
                et la{' '}
                <a href="/confidentialite" target="_blank" rel="noopener noreferrer" style={consentLink}>
                  politique de confidentialité
                </a>
              </span>
            }
          />
          {cguError && (
            <span id="acceptCgu-error" className="ep-error" role="alert" style={{ display: 'block' }}>
              {cguError}
            </span>
          )}
        </div>

        <button type="submit" disabled={loading || !acceptedCgu} className="ep-btn-primary ep-auth-submit">
          {loading ? 'Création…' : 'Créer mon compte'}
        </button>
      </form>
    </AuthCard>
  );
}

const consentLink: React.CSSProperties = { color: 'var(--red-text)', fontWeight: 700, textDecoration: 'none' };
