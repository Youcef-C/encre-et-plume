import Link from 'next/link';
import type { ReactNode } from 'react';
import './auth/auth.css';

// Redesign P23 / P24 — the minimal top bar the auth + onboarding screens draw INSTEAD of the site
// header: a 60px white bar with a 2px ink rule, the logo on the left, one action on the right.
//   mode="connexion"   → « Pas encore de compte ? » + red « S'inscrire »   (drawn on /connexion)
//   mode="inscription" → « Déjà un compte ? » + red « Se connecter »       (the mirror, /inscription)
//   children           → any right-hand content (the onboarding renders its progress + « Passer »)
// The site header must step aside on the routes that render this bar (wired by the lead in Header).
export default function AuthBar({ mode, children }: { mode?: 'connexion' | 'inscription'; children?: ReactNode }) {
  const right =
    children ??
    (mode === 'connexion' ? (
      <>
        <span className="ep-auth-bar__hint">Pas encore de compte ?</span>
        <Link href="/inscription" className="ep-btn-primary ep-auth-bar__cta">
          S&apos;inscrire
        </Link>
      </>
    ) : mode === 'inscription' ? (
      <>
        <span className="ep-auth-bar__hint">Déjà un compte ?</span>
        <Link href="/connexion" className="ep-btn-primary ep-auth-bar__cta">
          Se connecter
        </Link>
      </>
    ) : null);

  return (
    <header
      style={{
        height: 60,
        background: 'var(--surface)',
        borderBottom: '2px solid var(--ink)',
        display: 'flex',
        alignItems: 'center',
        gap: 16,
        padding: '0 clamp(14px, 3vw, 24px)',
        flexShrink: 0,
      }}
    >
      <Link
        href="/"
        aria-label="Encre & Plume, accueil"
        style={{ display: 'flex', alignItems: 'center', gap: 9, flex: '0 0 auto', textDecoration: 'none', color: 'var(--ink)' }}
      >
        <span aria-hidden="true" style={{ width: 18, height: 18, background: 'var(--red)', borderRadius: '50% 50% 50% 3px', flexShrink: 0 }} />
        <span className="ep-logo-text">Encre &amp; Plume</span>
      </Link>
      <div style={{ flex: 1, minWidth: 0 }} />
      {right}
    </header>
  );
}
