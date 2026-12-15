'use client';

// F-15: "Préférences de notification" — one row per category, two channel switches each.
// P14 redesign: a zebra row per category (label + a hint that spells out where it is delivered), the
// controls on the right. Mandatory categories (account, moderation) read « Toujours envoyé ».
// Optimistic toggle: flip local state → PATCH → status on success, revert on error.
// F-16: an e-mail-only category (the weekly digest) shows the E-mail switch alone (induced deviation: P14 draws
// two channels per row, the digest has no in-app side).

import { useEffect, useRef, useState } from 'react';
import { NOTIFICATION_TYPES } from '@encre-et-plume/shared';
import type { NotificationPreferenceRow, NotificationChannel } from '@encre-et-plume/shared';
import { getNotificationPreferences, updateNotificationPreferences } from '../lib/api';
import OnBrandSwitch from './form/OnBrandSwitch';

type StatusMsg = { kind: 'success' | 'error'; text: string };

/** The redesign's hint line, derived from the real channel pair. */
function channelHint(inApp: boolean, email: boolean): string {
  if (inApp && email) return 'Sur le site et par e-mail';
  if (inApp) return 'Sur le site seulement';
  if (email) return 'Par e-mail seulement';
  return 'Aucune notification';
}

export default function PreferencesNotifications() {
  const [rows, setRows] = useState<NotificationPreferenceRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<StatusMsg | null>(null);
  const statusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    getNotificationPreferences()
      .then((data) => setRows(data.preferences))
      .catch(() => setRows([]))
      .finally(() => setLoading(false));
  }, []);

  function showStatus(msg: StatusMsg) {
    setStatus(msg);
    if (statusTimer.current) clearTimeout(statusTimer.current);
    // Clear success after 4s; keep error until next action
    if (msg.kind === 'success') {
      statusTimer.current = setTimeout(() => setStatus(null), 4000);
    }
  }

  async function handleToggle(row: NotificationPreferenceRow, channel: NotificationChannel) {
    if (!rows) return;
    const prev = rows;
    const updated = rows.map((r) =>
      r.type === row.type
        ? { ...r, inApp: channel === 'in_app' ? !r.inApp : r.inApp, email: channel === 'email' ? !r.email : r.email }
        : r,
    );
    // Optimistic update
    setRows(updated);
    setStatus(null);

    try {
      const newEnabled = channel === 'in_app' ? !row.inApp : !row.email;
      const result = await updateNotificationPreferences([{ type: row.type, channel, enabled: newEnabled }]);
      setRows(result.preferences);
      showStatus({ kind: 'success', text: 'Préférences enregistrées.' });
    } catch {
      // Revert
      setRows(prev);
      showStatus({ kind: 'error', text: 'Une erreur est survenue. Veuillez réessayer.' });
    }
  }

  if (loading) {
    return (
      <div aria-busy="true">
        {NOTIFICATION_TYPES.map((m) => (
          <div key={m.type} className="ep-set-skel ep-skeleton-delayed" aria-hidden="true" />
        ))}
      </div>
    );
  }

  return (
    <>
      {/* aria-live region for toast announcements */}
      <div
        aria-live="polite"
        aria-atomic="true"
        style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0,0,0,0)' }}
      >
        {status?.text}
      </div>

      {status && (
        <p
          role={status.kind === 'error' ? 'alert' : 'status'}
          className={status.kind === 'error' ? 'ep-set-note ep-set-note--error' : 'ep-set-note'}
        >
          {status.text}
        </p>
      )}

      {NOTIFICATION_TYPES.map((meta) => {
        const row = rows?.find((r) => r.type === meta.type);
        const inApp = meta.emailOnly ? false : (row?.inApp ?? meta.defaultInApp);
        const email = row?.email ?? meta.defaultEmail;
        const current = row ?? { type: meta.type, group: meta.group, mandatory: false, inApp, email };
        const titleId = `pref-${meta.type}-title`;

        return (
          <div key={meta.type} role="group" aria-labelledby={titleId} className="ep-set-row">
            <span className="ep-set-text">
              <b id={titleId} className="ep-set-title">
                {meta.group}
              </b>
              {!meta.mandatory && <span className="ep-set-desc">{channelHint(inApp, email)}</span>}
            </span>
            <span className="ep-set-ctl">
              {meta.mandatory ? (
                <span className="ep-set-fact">Toujours envoyé</span>
              ) : (
                <>
                  {/* The caption names the channel on screen; the switch carries the full name. */}
                  {!meta.emailOnly && (
                    <span className="ep-set-chan">
                      <span aria-hidden="true">Site</span>
                      <OnBrandSwitch
                        id={`${meta.type}-inapp`}
                        label={`${meta.group}, dans l'app`}
                        checked={inApp}
                        onChange={() => void handleToggle(current, 'in_app')}
                        hideLabel
                      />
                    </span>
                  )}
                  <span className="ep-set-chan">
                    <span aria-hidden="true">E-mail</span>
                    <OnBrandSwitch
                      id={`${meta.type}-email`}
                      label={`${meta.group}, e-mail`}
                      checked={email}
                      onChange={() => void handleToggle(current, 'email')}
                      hideLabel
                    />
                  </span>
                </>
              )}
            </span>
          </div>
        );
      })}
    </>
  );
}
