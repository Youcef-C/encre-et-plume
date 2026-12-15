'use client';

// Read one application — redesign P12 « Voir la candidature » modal: Anton title + the call as a
// subtitle over a 2px ink rule, the applicant line, the message, the 90 × 116 samples, then the two
// decisions on a 2px-ruled surface2 footer. Two callers:
//   - MC-7 (owner): `application` is already loaded by the received list → « Candidature de <nom> »,
//     « Son message », Refuser / Accepter wired to `onDecide` while pending.
//   - MC-6 (applicant): `applicationId` → fetched from GET /me/applications/:id (the list omits the
//     message) → « Ma candidature », the status badge, « Votre message », no footer.
// Portalled to <body> so a dimmed (opacity) row can't fade it.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ApplicationDto, MyApplicationRow } from '@encre-et-plume/shared';
import { getMyApplication } from '../../lib/api';
import { useScrollLock } from '../../lib/useScrollLock';
import { formatBytes } from '../../lib/format';
import { relativeTime } from '../../lib/notifications';
import { focusTrap, overlayStyle, panelStyle, sectionLabel, errText } from '../appels/modalShell';
import { dotAvatar } from '../oeuvre/Sidebar';
import { XIcon } from '../icons';
import StatusBadge from './StatusBadge';
import { ROLE_LABEL } from '../../lib/calls';
import Parts from '../Parts';

// The redesign's red-outline role chip (« Dessinateur·rice »), shared with the received-list cards.
export const roleChip: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  fontSize: 11,
  fontWeight: 700,
  color: 'var(--red-text)',
  border: '1px solid var(--red)',
  borderRadius: 4,
  padding: '3px 8px',
  whiteSpace: 'nowrap',
};

// « title » — some call titles already carry their guillemets (« Lames de Brume »); never double them.
export const quoted = (title: string) => (title.startsWith('«') ? title : `« ${title} »`);

type Fetched = { status: 'loading' } | { status: 'ready'; app: MyApplicationRow } | { status: 'error' };

const sampleThumb: React.CSSProperties = { width: 90, height: 116, objectFit: 'cover', display: 'block' };

export default function ApplicationDetailModal({
  callTitle,
  onClose,
  applicationId,
  application,
  onDecide,
  busy = false,
  error = false,
}: {
  callTitle: string;
  onClose: () => void;
  /** MC-6 — the caller's own application, fetched. */
  applicationId?: string;
  /** MC-7 — a received application, already loaded. */
  application?: ApplicationDto;
  onDecide?: (status: 'accepted' | 'rejected') => void;
  busy?: boolean;
  error?: boolean;
}) {
  useScrollLock();
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = 'application-detail-title';
  const [fetched, setFetched] = useState<Fetched>({ status: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!applicationId) return;
    let cancelled = false;
    setFetched({ status: 'loading' });
    getMyApplication(applicationId)
      .then((app) => !cancelled && setFetched({ status: 'ready', app }))
      .catch(() => !cancelled && setFetched({ status: 'error' }));
    return () => {
      cancelled = true;
    };
  }, [applicationId, reloadKey]);

  const app: MyApplicationRow | ApplicationDto | null = application ?? (fetched.status === 'ready' ? fetched.app : null);
  const role = application ? application.appliedAs ?? application.applicant.role : null;
  const decidable = !!application && application.status === 'pending' && !!onDecide;

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div onClick={onClose} style={overlayStyle}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            onClose();
            return;
          }
          focusTrap(e, dialogRef);
        }}
        style={panelStyle(360)}
      >
        <div
          style={{
            flex: 'none',
            padding: '13px 16px',
            borderBottom: '2px solid var(--ink)',
            display: 'flex',
            alignItems: 'flex-start',
            gap: 10,
          }}
        >
          <span style={{ minWidth: 0 }}>
            <h2
              id={titleId}
              style={{
                fontFamily: 'var(--font-display)',
                fontWeight: 400,
                fontSize: 19,
                textTransform: 'uppercase',
                lineHeight: 1,
                margin: 0,
              }}
            >
              {application ? `Candidature de ${application.applicant.name}` : 'Ma candidature'}
            </h2>
            <span style={{ fontSize: 12, color: 'var(--muted2)', display: 'block', marginTop: 4 }}>{callTitle}</span>
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="cand-tap"
            style={{
              marginLeft: 'auto',
              background: 'none',
              border: 'none',
              color: 'var(--muted2)',
              cursor: 'pointer',
              padding: 4,
              minWidth: 28,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flex: 'none',
            }}
          >
            <XIcon size={14} />
          </button>
        </div>

        <div style={{ flex: '1 1 auto', overflowY: 'auto', padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {!app && fetched.status === 'loading' && (
            <div role="status" aria-label="Chargement de la candidature…">
              <div className="ep-skeleton-delayed" style={{ height: 20, width: '50%', background: 'var(--chip)', borderRadius: 4, marginBottom: 12 }} />
              <div className="ep-skeleton-delayed" style={{ height: 90, background: 'var(--chip)', borderRadius: 4, opacity: 0.6 }} />
            </div>
          )}

          {!app && fetched.status === 'error' && (
            <div role="alert">
              <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: '0 0 12px' }}>
                Impossible de charger votre candidature.
              </p>
              <button
                type="button"
                onClick={() => setReloadKey((k) => k + 1)}
                className="ep-btn-primary"
                style={{ fontSize: 12, padding: '9px 14px' }}
              >
                Réessayer
              </button>
            </div>
          )}

          {app && (
            <>
              {application ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 13 }}>
                  <span aria-hidden="true" style={dotAvatar(34, application.applicant.avatarUrl)} />
                  <b>{application.applicant.name}</b>
                  {role && <span style={roleChip}>{ROLE_LABEL[role]}</span>}
                  {application.status !== 'pending' && <StatusBadge status={application.status} />}
                  <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--muted2)' }}>
                    {relativeTime(application.createdAt)}
                  </span>
                </div>
              ) : (
                <div>
                  <StatusBadge status={app.status} />
                </div>
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                <div style={sectionLabel}>{application ? 'Son message' : 'Votre message'}</div>
                {app.message && app.message.trim() ? (
                  <p style={{ fontSize: 14, lineHeight: 1.55, color: 'var(--ink)', margin: 0, whiteSpace: 'pre-wrap' }}>
                    {app.message}
                  </p>
                ) : (
                  <p style={{ fontSize: 13, color: 'var(--muted)', margin: 0 }}>Aucun message.</p>
                )}
              </div>

              {app.samples.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  <div style={sectionLabel}>Échantillons</div>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                    {app.samples.map((s, i) =>
                      s.kind === 'image' ? (
                        <a key={i} href={s.url} target="_blank" rel="noreferrer" aria-label={`Voir l'échantillon ${i + 1}`}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={s.url} alt="" width={90} height={116} className="ep-hatch" style={sampleThumb} />
                        </a>
                      ) : (
                        <a
                          key={i}
                          href={s.url}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`Ouvrir le document ${i + 1}`}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 7,
                            fontSize: 13,
                            fontWeight: 700,
                            color: 'var(--ink)',
                            border: '1px solid var(--ink)',
                            borderRadius: 4,
                            padding: '8px 12px',
                            minHeight: 44,
                            boxSizing: 'border-box',
                            textDecoration: 'none',
                          }}
                        >
                          <Parts items={['PDF', s.size != null && formatBytes(s.size)]} />
                        </a>
                      ),
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {decidable && (
          <div
            style={{
              flex: 'none',
              padding: '13px 18px',
              borderTop: '2px solid var(--ink)',
              background: 'var(--surface2)',
              display: 'flex',
              justifyContent: 'flex-end',
              alignItems: 'center',
              gap: 9,
              flexWrap: 'wrap',
            }}
          >
            {error && (
              <span role="alert" style={{ ...errText, margin: 0, marginRight: 'auto' }}>
                Action impossible.
              </span>
            )}
            <button
              type="button"
              onClick={() => onDecide?.('rejected')}
              disabled={busy}
              className="ep-btn-secondary cand-tap"
              style={{ fontSize: 12, padding: '9px 14px' }}
            >
              Refuser
            </button>
            <button
              type="button"
              onClick={() => onDecide?.('accepted')}
              disabled={busy}
              className="ep-btn-primary cand-tap"
              style={{ fontSize: 12, padding: '9px 14px' }}
            >
              Accepter
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
