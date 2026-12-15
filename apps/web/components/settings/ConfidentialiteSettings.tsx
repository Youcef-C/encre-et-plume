'use client';

// F-19 "Confidentialité" — the DM-privacy control (P14 redesign row « Qui peut m’écrire »). An
// on-brand OnBrandSelect (never a native select) over `dmPolicy` (anyone / requests / contacts). MC-9
// routes a new non-contact DM on this preference. Auto-applies on change (no "Appliquer" button —
// convention) via PATCH /accounts/me/preferences, then refreshes the session so the value persists.
import { useEffect, useRef, useState } from 'react';
import { DM_POLICY_DEFAULT, type DmPolicy } from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import { updateMyPreferences } from '../../lib/api';
import OnBrandSelect from '../form/OnBrandSelect';

const DM_POLICY_LABELS: Record<DmPolicy, string> = {
  anyone: 'Tout le monde',
  requests: 'Demandes de message',
  contacts: 'Contacts uniquement',
};

export default function ConfidentialiteSettings() {
  const { account, refresh } = useSession();
  const [value, setValue] = useState<DmPolicy>(account?.preferences.dmPolicy ?? DM_POLICY_DEFAULT);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Keep the control in sync if the session account changes underneath (e.g. a background refresh).
  useEffect(() => {
    if (account) setValue(account.preferences.dmPolicy);
  }, [account]);

  useEffect(() => () => {
    if (savedTimer.current) clearTimeout(savedTimer.current);
  }, []);

  if (!account) return null;

  async function apply(next: DmPolicy) {
    const previous = value;
    setValue(next); // optimistic
    setError(false);
    setSaved(false);
    try {
      await updateMyPreferences({ dmPolicy: next });
      await refresh();
      setSaved(true);
      if (savedTimer.current) clearTimeout(savedTimer.current);
      savedTimer.current = setTimeout(() => setSaved(false), 4000);
    } catch {
      setValue(previous); // revert
      setError(true);
    }
  }

  return (
    <>
      {saved && (
        <p role="status" className="ep-set-note">
          Préférence enregistrée.
        </p>
      )}
      {error && (
        <p role="alert" className="ep-set-note ep-set-note--error">
          Enregistrement impossible. Réessayez.
        </p>
      )}
      <div className="ep-set-row">
        <span className="ep-set-text">
          <label htmlFor="dm-policy" className="ep-set-title">
            Qui peut m’écrire
          </label>
          <span className="ep-set-desc">
            Détermine comment un message d&apos;un membre hors de vos contacts vous parvient.
          </span>
        </span>
        <span className="ep-set-ctl">
          <OnBrandSelect
            id="dm-policy"
            value={value}
            aria-label="Qui peut m’écrire"
            onChange={(e) => void apply(e.target.value as DmPolicy)}
            style={{ fontSize: 12, padding: '7px 11px', minWidth: 190 }}
          >
            <option value="anyone">{DM_POLICY_LABELS.anyone}</option>
            <option value="requests">{DM_POLICY_LABELS.requests}</option>
            <option value="contacts">{DM_POLICY_LABELS.contacts}</option>
          </OnBrandSelect>
        </span>
      </div>
    </>
  );
}
