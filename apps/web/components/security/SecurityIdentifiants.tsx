'use client';

// F-18: Security rows — change email + change password.
// P14 redesign: two zebra rows (« Adresse e-mail » → Modifier, « Mot de passe » → Changer); each
// button unfolds its form right under the row. Rendered as a fragment so the rows stay siblings of
// the other Sécurité rows (the zebra counts across them).

import { useEffect, useState } from 'react';
import { changeEmail, changePassword, getSecurityOverview } from '../../lib/api';
import { useSession } from '../../lib/session';
import type { ApiError } from '@encre-et-plume/shared';
import { INVALID_PASSWORD } from '@encre-et-plume/shared';
import Parts from '../Parts';

type EmailState = 'idle' | 'saving' | 'pending' | 'error';
type PasswordState = 'idle' | 'saving' | 'success' | 'error';

export default function SecurityIdentifiants() {
  const { account } = useSession();
  const [emailOpen, setEmailOpen] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);

  // --- email form ---
  const [newEmail, setNewEmail] = useState('');
  const [emailPassword, setEmailPassword] = useState('');
  const [emailState, setEmailState] = useState<EmailState>('idle');
  const [emailError, setEmailError] = useState<string | null>(null);
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);

  // --- password form ---
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwState, setPwState] = useState<PasswordState>('idle');
  const [pwError, setPwError] = useState<string | null>(null);

  // Seed pending email state from overview on mount
  useEffect(() => {
    getSecurityOverview()
      .then((ov) => { if (ov.pendingEmail) setPendingEmail(ov.pendingEmail); })
      .catch(() => {}); // best-effort
  }, []);

  // --- email submit ---
  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setEmailError(null);
    setEmailState('saving');
    try {
      const res = await changeEmail({ newEmail, password: emailPassword });
      setPendingEmail(res.pendingEmail);
      setEmailState('pending');
      setNewEmail('');
      setEmailPassword('');
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.error === INVALID_PASSWORD) {
        setEmailError('Mot de passe incorrect.');
      } else {
        setEmailError(apiErr.message ?? 'Une erreur est survenue.');
      }
      setEmailState('error');
    }
  };

  // --- password submit ---
  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwError(null);
    if (newPassword !== confirmPassword) {
      setPwError('Les mots de passe ne correspondent pas.');
      return;
    }
    setPwState('saving');
    try {
      await changePassword({ currentPassword, newPassword });
      setPwState('success');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.error === INVALID_PASSWORD) {
        setPwError('Mot de passe incorrect.');
      } else {
        setPwError(apiErr.message ?? 'Une erreur est survenue.');
      }
      setPwState('error');
    }
  };

  return (
    <>
      {/* ── Adresse e-mail ─────────────────────────────────────────── */}
      <div className="ep-set-row">
        <span className="ep-set-text">
          <h3 className="ep-set-title">Adresse e-mail</h3>
          {account && (
            <span className="ep-set-desc">
              <Parts items={[account.email, account.emailVerified ? 'vérifiée' : 'non vérifiée']} />
            </span>
          )}
          {pendingEmail && (
            <span role="status" className="ep-set-desc">
              En attente de confirmation : <b style={{ color: 'var(--ink)' }}>{pendingEmail}</b>
            </span>
          )}
        </span>
        <span className="ep-set-ctl">
          <button
            type="button"
            className="ep-btn-compact ep-btn-compact--secondary"
            aria-expanded={emailOpen}
            aria-controls="security-email-panel"
            onClick={() => setEmailOpen((v) => !v)}
          >
            Modifier
          </button>
        </span>
      </div>
      {emailOpen && (
        <div id="security-email-panel" className="ep-set-panel">
          {emailState === 'pending' && pendingEmail && (
            <p role="status" style={{ margin: 0 }}>
              Un e-mail de confirmation a été envoyé à <b style={{ color: 'var(--ink)' }}>{pendingEmail}</b>.
              Votre adresse changera après confirmation.
            </p>
          )}
          <form
            onSubmit={(e) => void handleEmailSubmit(e)}
            noValidate
            aria-label="Modifier l'adresse e-mail"
          >
            <div>
              <label htmlFor="new-email" className="ep-label">
                Nouvelle adresse e-mail
              </label>
              <input
                id="new-email"
                type="email"
                autoComplete="email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                className="ep-input"
                required
              />
            </div>
            <div>
              <label htmlFor="email-current-password" className="ep-label">
                Mot de passe actuel
              </label>
              <input
                id="email-current-password"
                type="password"
                autoComplete="current-password"
                value={emailPassword}
                onChange={(e) => setEmailPassword(e.target.value)}
                className="ep-input"
                required
              />
            </div>
            {emailError && (
              <p role="alert" className="ep-error" style={{ margin: 0 }}>
                {emailError}
              </p>
            )}
            <div>
              <button
                type="submit"
                className="ep-btn-primary"
                disabled={emailState === 'saving' || !newEmail || !emailPassword}
              >
                {emailState === 'saving' ? 'Enregistrement…' : 'Enregistrer l\'e-mail'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ── Mot de passe ───────────────────────────────────────────── */}
      <div className="ep-set-row">
        <span className="ep-set-text">
          <h3 className="ep-set-title">Mot de passe</h3>
        </span>
        <span className="ep-set-ctl">
          <button
            type="button"
            className="ep-btn-compact ep-btn-compact--secondary"
            aria-expanded={pwOpen}
            aria-controls="security-password-panel"
            onClick={() => setPwOpen((v) => !v)}
          >
            Changer
          </button>
        </span>
      </div>
      {pwOpen && (
        <div id="security-password-panel" className="ep-set-panel">
          {pwState === 'success' && (
            <p role="status" style={{ margin: 0, color: 'var(--ink)', fontWeight: 700 }}>
              Mot de passe mis à jour. Vos autres sessions ont été déconnectées.
            </p>
          )}
          <form
            onSubmit={(e) => void handlePasswordSubmit(e)}
            noValidate
            aria-label="Modifier le mot de passe"
          >
            <div>
              <label htmlFor="current-password" className="ep-label">
                Mot de passe actuel
              </label>
              <input
                id="current-password"
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="ep-input"
                required
              />
            </div>
            <div>
              <label htmlFor="new-password" className="ep-label">
                Nouveau mot de passe
              </label>
              <input
                id="new-password"
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="ep-input"
                minLength={8}
                required
              />
            </div>
            <div>
              <label htmlFor="confirm-password" className="ep-label">
                Confirmer le nouveau mot de passe
              </label>
              <input
                id="confirm-password"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="ep-input"
                required
              />
            </div>
            {pwError && (
              <p role="alert" className="ep-error" style={{ margin: 0 }}>
                {pwError}
              </p>
            )}
            <div>
              <button
                type="submit"
                className="ep-btn-primary"
                disabled={pwState === 'saving' || !currentPassword || !newPassword || !confirmPassword}
              >
                {pwState === 'saving' ? 'Enregistrement…' : 'Enregistrer le mot de passe'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
