'use client';

// DR-10 — Paramètres "Contenu 18+" section: shows the current isAdult status derived from the
// account's birthdate, lets the viewer set/update that birthdate (PATCH /accounts/me/birthdate),
// and revoke the remembered "Ne plus me demander" clearance on this device (lib/ageGate.ts).
// P14 redesign rows: « Afficher le contenu 18+ » (the status), the birthdate, « Redemander mon âge »
// (the device clearance reset). The drawn « Flouter les couvertures sensibles » switch has no backing
// preference and is not rendered.
import { useEffect, useRef, useState } from 'react';
import { isPlausibleBirthdate } from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import { getMyBirthdate, updateMyBirthdate } from '../../lib/api';
import { revokeAge, useAgeCleared } from '../../lib/ageGate';

export default function AdultContentSettings() {
  const { account, refresh } = useSession();
  const cleared = useAgeCleared(account);
  const [birthdate, setBirthdate] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Prefill from the account's own saved birthdate so a previously-set date stays visible
  // instead of showing a blank input every time the panel mounts.
  useEffect(() => {
    if (!account) return;
    let cancelled = false;
    getMyBirthdate()
      .then((res) => {
        if (!cancelled && res.birthdate) setBirthdate(res.birthdate);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [account]);

  useEffect(() => () => {
    if (savedTimer.current) clearTimeout(savedTimer.current);
  }, []);

  if (!account) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaved(false);
    if (!birthdate || !isPlausibleBirthdate(birthdate)) {
      setError('Date invalide');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await updateMyBirthdate(birthdate);
      await refresh();
      setSaved(true);
      if (savedTimer.current) clearTimeout(savedTimer.current);
      savedTimer.current = setTimeout(() => setSaved(false), 4000);
    } catch {
      setError('Date invalide');
    } finally {
      setSaving(false);
    }
  }

  function handleRevoke() {
    revokeAge(account);
    setRevoked(true);
  }

  const statusText =
    account.isAdult === true
      ? 'Vous avez accès au contenu réservé aux adultes (18+).'
      : account.isAdult === false
        ? 'Accès restreint : votre profil indique que vous êtes une personne mineure.'
        : 'Date de naissance non renseignée.';

  return (
    <>
      <div className="ep-set-row">
        <span className="ep-set-text">
          <b className="ep-set-title">Afficher le contenu 18+</b>
          <span role="status" className="ep-set-desc">
            {statusText}
          </span>
        </span>
      </div>

      <form
        onSubmit={(e) => void handleSubmit(e)}
        noValidate
        aria-label="Accès au contenu 18+"
        className="ep-set-row"
      >
        <span className="ep-set-text">
          <label htmlFor="adult-content-birthdate" className="ep-set-title">
            Date de naissance
          </label>
          {error ? (
            <span id="adult-content-birthdate-error" className="ep-set-desc" role="alert" style={{ color: 'var(--red-text)', fontWeight: 700 }}>
              {error}
            </span>
          ) : (
            saved && (
              <span role="status" className="ep-set-desc" style={{ color: 'var(--ink)', fontWeight: 700 }}>
                Date de naissance mise à jour.
              </span>
            )
          )}
        </span>
        <span className="ep-set-ctl">
          <input
            id="adult-content-birthdate"
            name="birthdate"
            type="date"
            autoComplete="bday"
            value={birthdate}
            onChange={(e) => setBirthdate(e.target.value)}
            aria-invalid={!!error}
            aria-describedby={error ? 'adult-content-birthdate-error' : undefined}
            className="ep-input"
            style={{ width: 'auto', fontSize: 12, padding: '6px 10px' }}
          />
          <button
            type="submit"
            className="ep-btn-compact ep-btn-compact--secondary"
            disabled={saving || !birthdate}
          >
            {saving ? 'Enregistrement…' : account.isAdult === null ? 'Définir' : 'Mettre à jour'}
          </button>
        </span>
      </form>

      {account.isAdult === true && (
        <div className="ep-set-row">
          <span className="ep-set-text">
            <b className="ep-set-title">Redemander mon âge</b>
            {revoked ? (
              <span role="status" className="ep-set-desc" style={{ color: 'var(--ink)', fontWeight: 700 }}>
                Confirmation réinitialisée sur cet appareil.
              </span>
            ) : (
              <span className="ep-set-desc">
                Si vous avez coché « Ne plus me demander » lors d&apos;un précédent accès à du contenu
                18+, cette confirmation est mémorisée sur cet appareil. Réinitialisez-la pour qu&apos;elle
                vous soit de nouveau demandée.
              </span>
            )}
          </span>
          <span className="ep-set-ctl">
            <button
              type="button"
              onClick={handleRevoke}
              disabled={!cleared}
              aria-label="Réactiver la confirmation 18+ sur cet appareil"
              className="ep-btn-compact ep-btn-compact--secondary"
            >
              Réactiver
            </button>
          </span>
        </div>
      )}
    </>
  );
}
