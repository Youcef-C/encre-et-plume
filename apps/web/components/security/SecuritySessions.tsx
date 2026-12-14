'use client';

// F-18: Security row — active sessions. P14 redesign: the row counts the connected devices and its
// « Voir » button opens the drawn « Sessions actives » modal (one line per device + Déconnecter,
// footer Fermer / Tout déconnecter). Rendered as a fragment so the row stays a sibling of the other
// Sécurité rows. The redesign's city slot shows the session IP (the only location the API has).

import { useEffect, useRef, useState } from 'react';
import { getSessions, revokeSession, revokeOtherSessions } from '../../lib/api';
import type { SessionSummary } from '@encre-et-plume/shared';
import type { ApiError } from '@encre-et-plume/shared';
import { XIcon } from '../icons';
import Parts from '../Parts';

// ponytail: simple UA → browser / OS names; no UA-parser lib
function parseDevice(ua: string | null): string {
  if (!ua) return 'Appareil inconnu';
  if (/Edg\//i.test(ua)) return 'Edge';
  if (/Firefox\//i.test(ua)) return 'Firefox';
  if (/OPR\//i.test(ua) || /Opera/i.test(ua)) return 'Opera';
  if (/Chrome\//i.test(ua)) return 'Chrome';
  if (/Safari\//i.test(ua)) return 'Safari';
  return 'Navigateur';
}
function parseOs(ua: string | null): string | null {
  if (!ua) return null;
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macOS';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Linux/i.test(ua)) return 'Linux';
  return null;
}

// ponytail: no dayjs/date-fns — simple relative time
function relativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "à l'instant";
  if (mins < 60) return `il y a ${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `il y a ${hours} h`;
  const days = Math.floor(hours / 24);
  return `il y a ${days} j`;
}

// Reuse focus-trap pattern from SupprimerCompteModal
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

export default function SecuritySessions() {
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [revokeOthersLoading, setRevokeOthersLoading] = useState(false);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const load = async () => {
    try {
      const data = await getSessions();
      setSessions(data.sessions);
      setLoadError(null);
    } catch (err) {
      const apiErr = err as ApiError;
      setLoadError(apiErr.message ?? 'Impossible de charger les sessions.');
    }
  };

  useEffect(() => { void load(); }, []);

  useEffect(() => {
    if (open) requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLElement>('button')?.focus());
  }, [open]);

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleRevoke = async (id: string) => {
    setRevoking(id);
    try {
      await revokeSession(id);
    } catch {
      // best-effort; reload anyway to show current state
    }
    await load();
    setRevoking(null);
  };

  const handleRevokeOthers = async () => {
    setRevokeOthersLoading(true);
    try {
      await revokeOtherSessions();
    } catch {
      // best-effort; reload anyway to show current state
    }
    await load();
    setRevokeOthersLoading(false);
  };

  const count = sessions?.length ?? 0;
  const hasOthers = (sessions ?? []).some((s) => !s.current);

  return (
    <>
      <div className="ep-set-row">
        <span className="ep-set-text">
          <h3 className="ep-set-title">Sessions actives</h3>
          {loadError ? (
            <span role="alert" className="ep-set-desc" style={{ color: 'var(--red-text)' }}>
              {loadError}
            </span>
          ) : (
            sessions && (
              <span className="ep-set-desc">
                {count} {count > 1 ? 'appareils connectés' : 'appareil connecté'}
              </span>
            )
          )}
        </span>
        <span className="ep-set-ctl">
          <button
            ref={triggerRef}
            type="button"
            className="ep-btn-compact ep-btn-compact--secondary"
            onClick={() => setOpen(true)}
            disabled={!sessions}
            aria-haspopup="dialog"
          >
            Voir
          </button>
        </span>
      </div>

      {open && (
        <>
          <div aria-hidden="true" className="ep-set-scrim" onClick={close} />
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="sessions-title"
            className="ep-set-modal"
            onKeyDown={(e) => {
              if (e.key === 'Escape') close();
              trapFocus(e, dialogRef);
            }}
          >
            <div className="ep-set-modal-head">
              <h2 id="sessions-title">Sessions actives</h2>
              <button type="button" className="ep-set-modal-x" aria-label="Fermer" onClick={close}>
                <XIcon size={14} />
              </button>
            </div>
            <div className="ep-set-modal-body">
              {count === 0 && <p style={{ margin: 0 }}>Aucune session active.</p>}
              {(sessions ?? []).map((s) => {
                const device = parseDevice(s.userAgent);
                return (
                  <div
                    key={s.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      borderBottom: '1px solid var(--line)',
                      paddingBottom: 10,
                    }}
                  >
                    <span style={{ minWidth: 0, flex: 1 }}>
                      <b style={{ display: 'block', fontSize: 12, color: 'var(--ink)', overflowWrap: 'anywhere' }}>
                        <Parts items={[device, parseOs(s.userAgent), s.ip]} />
                      </b>
                      <span style={{ fontSize: 11, color: 'var(--muted2)' }}>
                        {s.current ? 'cet appareil' : relativeTime(s.lastSeenAt)}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleRevoke(s.id)}
                      disabled={s.current || revoking === s.id}
                      className="ep-set-textbtn"
                      aria-label={`Déconnecter la session ${device}`}
                    >
                      {revoking === s.id ? 'Déconnexion…' : 'Déconnecter'}
                    </button>
                  </div>
                );
              })}
            </div>
            <div className="ep-set-modal-foot">
              <button type="button" className="ep-btn-secondary" onClick={close}>
                Fermer
              </button>
              {/* Every OTHER session: the current one stays signed in. */}
              <button
                type="button"
                className="ep-btn-danger"
                onClick={() => void handleRevokeOthers()}
                disabled={!hasOthers || revokeOthersLoading}
              >
                {revokeOthersLoading ? 'Déconnexion…' : 'Tout déconnecter'}
              </button>
            </div>
          </div>
        </>
      )}
    </>
  );
}
