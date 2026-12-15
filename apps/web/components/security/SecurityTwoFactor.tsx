'use client';

// F-18: Security row — 2FA enable/disable flow (TOTP, strictly opt-in).
// P14 redesign: one zebra row (« Double authentification » → Activer); the setup / backup-code steps
// unfold under it, and the disable confirmation is the P14 modal frame. Rendered as a fragment so
// the row stays a sibling of the other Sécurité rows.

import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  getSecurityOverview,
  twoFactorSetup,
  twoFactorConfirm,
  twoFactorDisable,
} from '../../lib/api';
import type { ApiError, TwoFactorSetupResponse } from '@encre-et-plume/shared';
import { TWO_FACTOR_INVALID_CODE } from '@encre-et-plume/shared';
import { XIcon } from '../icons';

type TfaState = 'loading' | 'disabled' | 'setup' | 'codes' | 'enabled';

// Reuse focus-trap pattern
function trapFocus(e: React.KeyboardEvent, ref: React.RefObject<HTMLDivElement | null>) {
  if (e.key !== 'Tab' || !ref.current) return;
  const els = Array.from(
    ref.current.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  );
  if (!els.length) return;
  const first = els[0];
  const last = els[els.length - 1];
  if (e.shiftKey) {
    if (document.activeElement === first) { e.preventDefault(); last.focus(); }
  } else {
    if (document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
}

export default function SecurityTwoFactor() {
  const [tfaState, setTfaState] = useState<TfaState>('loading');
  const [setupData, setSetupData] = useState<TwoFactorSetupResponse | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [confirmCode, setConfirmCode] = useState('');
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [setupLoading, setSetupLoading] = useState(false);

  // Disable modal
  const [disableOpen, setDisableOpen] = useState(false);
  const [disablePassword, setDisablePassword] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [disableError, setDisableError] = useState<string | null>(null);
  const [disableLoading, setDisableLoading] = useState(false);

  const dialogRef = useRef<HTMLDivElement>(null);
  const disableTriggerRef = useRef<HTMLButtonElement>(null);

  // Load overview
  useEffect(() => {
    getSecurityOverview()
      .then((ov) => setTfaState(ov.twoFactorEnabled ? 'enabled' : 'disabled'))
      .catch(() => setTfaState('disabled')); // fail-open to disabled
  }, []);

  // Generate QR when we have a provisioning URI
  useEffect(() => {
    if (!setupData?.provisioningUri) return;
    QRCode.toDataURL(setupData.provisioningUri, { margin: 2, width: 200 })
      .then((url) => setQrUrl(url))
      .catch(() => setQrUrl(null));
  }, [setupData?.provisioningUri]);

  // Focus disable dialog
  useEffect(() => {
    if (disableOpen) {
      requestAnimationFrame(() => {
        dialogRef.current?.querySelector<HTMLElement>('input')?.focus();
      });
    } else {
      disableTriggerRef.current?.focus();
    }
  }, [disableOpen]);

  const handleSetup = async () => {
    setSetupLoading(true);
    try {
      const data = await twoFactorSetup();
      setSetupData(data);
      setTfaState('setup');
    } catch {
      // stay on disabled
    } finally {
      setSetupLoading(false);
    }
  };

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setConfirmError(null);
    try {
      const res = await twoFactorConfirm({ code: confirmCode });
      setBackupCodes(res.backupCodes);
      setTfaState('codes');
      setConfirmCode('');
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.error === TWO_FACTOR_INVALID_CODE) {
        setConfirmError('Code invalide.');
      } else {
        setConfirmError(apiErr.message ?? 'Une erreur est survenue.');
      }
    }
  };

  const handleAckCodes = () => {
    setBackupCodes([]);
    setSetupData(null);
    setQrUrl(null);
    setTfaState('enabled');
  };

  const handleDisable = async (e: React.FormEvent) => {
    e.preventDefault();
    setDisableError(null);
    setDisableLoading(true);
    try {
      await twoFactorDisable({ password: disablePassword, code: disableCode });
      setDisableOpen(false);
      setDisablePassword('');
      setDisableCode('');
      setTfaState('disabled');
    } catch (err) {
      const apiErr = err as ApiError;
      setDisableError(apiErr.message ?? 'Une erreur est survenue.');
    } finally {
      setDisableLoading(false);
    }
  };

  if (tfaState === 'loading') {
    return <div className="ep-set-skel ep-skeleton-delayed" aria-hidden="true" />;
  }

  const on = tfaState === 'enabled' || tfaState === 'codes';

  return (
    <>
      {/* P14 row: « Double authentification » → Activer (red) / Désactiver */}
      <div className="ep-set-row">
        <span className="ep-set-text">
          <h3 className="ep-set-title">Double authentification</h3>
          <span className="ep-set-desc">
            Application d’authentification : <b style={{ color: on ? 'var(--ink)' : 'var(--muted2)' }}>{on ? 'Activée' : 'Désactivée'}</b>
          </span>
        </span>
        <span className="ep-set-ctl">
          {tfaState === 'disabled' && (
            <button
              type="button"
              className="ep-btn-compact ep-btn-compact--primary"
              onClick={() => void handleSetup()}
              disabled={setupLoading}
            >
              {setupLoading ? 'Chargement…' : 'Activer'}
            </button>
          )}
          {tfaState === 'enabled' && (
            <button
              ref={disableTriggerRef}
              type="button"
              className="ep-btn-compact ep-btn-compact--secondary"
              onClick={() => setDisableOpen(true)}
            >
              Désactiver
            </button>
          )}
        </span>
      </div>

      {/* ── Setup step: QR + manual secret + confirm code ── */}
      {tfaState === 'setup' && setupData && (
        <div className="ep-set-panel">
          <p style={{ margin: 0 }}>
            Scannez ce QR code avec votre application TOTP (Authy, Google Authenticator, etc.)
            ou saisissez le secret manuellement.
          </p>

          {qrUrl && (
            // eslint-disable-next-line @next/next/no-img-element -- CLAUDE.md: no next/image; plain <img> required
            <img
              src={qrUrl}
              alt="QR code d'activation 2FA"
              aria-label="QR code"
              width={200}
              height={200}
              style={{ border: '1px solid var(--line)', borderRadius: 4, display: 'block', background: '#fff' }}
            />
          )}

          {/* Copyable secret — a11y text alternative */}
          <div
            style={{
              background: 'var(--surface2)',
              border: '1px solid var(--line)',
              borderRadius: 4,
              padding: '9px 11px',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              flexWrap: 'wrap',
              maxWidth: 420,
            }}
          >
            <span style={{ color: 'var(--muted2)' }}>Secret :</span>
            <code
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: 13,
                letterSpacing: '0.1em',
                color: 'var(--ink)',
                userSelect: 'all',
                flex: 1,
                minWidth: 0,
                overflowWrap: 'anywhere',
              }}
            >
              {setupData.secret}
            </code>
            <button
              type="button"
              className="ep-btn-compact ep-btn-compact--secondary"
              onClick={() => void navigator.clipboard.writeText(setupData.secret)}
              aria-label="Copier le secret"
            >
              Copier
            </button>
          </div>

          <form onSubmit={(e) => void handleConfirm(e)} noValidate>
            <div>
              <label htmlFor="totp-confirm-code" className="ep-label">
                Code de vérification
              </label>
              <input
                id="totp-confirm-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={confirmCode}
                onChange={(e) => setConfirmCode(e.target.value.replace(/\D/g, ''))}
                className="ep-input"
                style={{ fontFamily: 'var(--font-mono)', letterSpacing: '0.2em', maxWidth: 200 }}
                required
              />
            </div>
            {confirmError && (
              <p role="alert" className="ep-error" style={{ margin: 0 }}>
                {confirmError}
              </p>
            )}
            <div>
              <button type="submit" className="ep-btn-primary" disabled={confirmCode.length < 6}>
                Confirmer
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ── Backup codes (shown once) ── */}
      {tfaState === 'codes' && (
        <div className="ep-set-panel">
          <p
            style={{
              margin: 0,
              padding: '9px 11px',
              borderRadius: 4,
              background: 'var(--red-soft)',
              color: 'var(--red-text)',
              fontWeight: 700,
            }}
          >
            Conservez-les précieusement : ils ne seront plus affichés.
          </p>
          <ul
            style={{
              listStyle: 'none',
              padding: 0,
              margin: 0,
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))',
              gap: 7,
            }}
          >
            {backupCodes.map((code) => (
              <li
                key={code}
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: 13,
                  letterSpacing: '0.08em',
                  color: 'var(--ink)',
                  background: 'var(--surface2)',
                  border: '1px solid var(--line)',
                  borderRadius: 4,
                  padding: '7px 10px',
                  userSelect: 'all',
                  textAlign: 'center',
                }}
              >
                {code}
              </li>
            ))}
          </ul>
          <div>
            <button type="button" className="ep-btn-primary" onClick={handleAckCodes}>
              J&apos;ai enregistré mes codes
            </button>
          </div>
        </div>
      )}

      {/* ── Disable modal (the P14 modal frame: 1px ink, small Anton title + close, grey footer) ── */}
      {disableOpen && (
        <>
          <div
            aria-hidden="true"
            className="ep-set-scrim"
            onClick={() => { if (!disableLoading) setDisableOpen(false); }}
          />
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="disable-2fa-title"
            className="ep-set-modal"
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !disableLoading) setDisableOpen(false);
              trapFocus(e, dialogRef);
            }}
          >
            <div className="ep-set-modal-head">
              <h2 id="disable-2fa-title">Désactiver la double authentification</h2>
              <button
                type="button"
                className="ep-set-modal-x"
                aria-label="Fermer"
                onClick={() => setDisableOpen(false)}
                disabled={disableLoading}
              >
                <XIcon size={14} />
              </button>
            </div>
            <form onSubmit={(e) => void handleDisable(e)} noValidate style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
              <div className="ep-set-modal-body">
                <p style={{ margin: 0 }}>
                  Saisissez votre mot de passe et un code TOTP ou de secours pour confirmer.
                </p>
                <div>
                  <label htmlFor="disable-2fa-password" className="ep-label">
                    Mot de passe
                  </label>
                  <input
                    id="disable-2fa-password"
                    type="password"
                    autoComplete="current-password"
                    value={disablePassword}
                    onChange={(e) => setDisablePassword(e.target.value)}
                    className="ep-input"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="disable-2fa-code" className="ep-label">
                    Code de vérification
                  </label>
                  <input
                    id="disable-2fa-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={disableCode}
                    onChange={(e) => setDisableCode(e.target.value)}
                    className="ep-input"
                    required
                  />
                </div>
                {disableError && (
                  <p role="alert" className="ep-error" style={{ margin: 0 }}>
                    {disableError}
                  </p>
                )}
              </div>
              <div className="ep-set-modal-foot">
                <button
                  type="button"
                  className="ep-btn-secondary"
                  onClick={() => setDisableOpen(false)}
                  disabled={disableLoading}
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  className="ep-btn-primary"
                  disabled={disableLoading || !disablePassword || !disableCode}
                >
                  {disableLoading ? 'Désactivation…' : 'Confirmer la désactivation'}
                </button>
              </div>
            </form>
          </div>
        </>
      )}
    </>
  );
}
