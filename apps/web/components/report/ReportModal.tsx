'use client';

// PUB-6 « Signaler » modal. Modal mechanics copied from BlockConfirmModal (focus trap, Esc, scroll
// lock); the reason list is a labelled radiogroup, focus returns to the opener on close.
import { useEffect, useRef, useState } from 'react';
import {
  REPORT_DETAILS_MAX,
  REPORT_REASONS,
  REPORT_REASON_LABEL,
  type ApiError,
  type ReportReason,
  type ReportTargetType,
} from '@encre-et-plume/shared';
import { createReport } from '../../lib/api';
import { useScrollLock } from '../../lib/useScrollLock';
import { XIcon } from '../icons';

export interface ReportTarget {
  type: ReportTargetType;
  id: string;
}

function focusTrap(e: React.KeyboardEvent, dialogRef: React.RefObject<HTMLDivElement | null>) {
  if (e.key !== 'Tab' || !dialogRef.current) return;
  const focusable = Array.from(
    dialogRef.current.querySelectorAll<HTMLElement>(
      'button:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  );
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

const footerBtn: React.CSSProperties = { flex: 1, fontSize: 12, padding: 9, minHeight: 44 };

export default function ReportModal({
  target,
  onClose,
  onSent,
}: {
  target: ReportTarget;
  onClose: () => void;
  onSent: () => void;
}) {
  useScrollLock();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    return () => opener?.focus?.();
  }, []);

  async function submit() {
    if (pending) return;
    if (!reason) {
      setError('Choisissez un motif.');
      return;
    }
    setPending(true);
    setError(null);
    try {
      await createReport({
        targetType: target.type,
        targetId: target.id,
        reason,
        ...(details.trim() ? { details: details.trim() } : {}),
      });
      onSent();
    } catch (err) {
      setError((err as ApiError).message ?? 'Une erreur est survenue. Veuillez réessayer.');
      setPending(false);
    }
  }

  return (
    <div
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 80, background: 'rgba(22,19,15,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="report-modal-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => (e.key === 'Escape' ? onClose() : focusTrap(e, dialogRef))}
        style={{ width: 380, maxWidth: '100%', maxHeight: 'calc(100dvh - 48px)', overflowY: 'auto', background: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--ink)', borderRadius: 4, outline: 'none' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 11, padding: '11px 14px', borderBottom: '1px solid var(--line)' }}>
          <div id="report-modal-title" style={{ fontFamily: 'var(--font-display)', fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase' }}>
            Signaler
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            style={{ marginLeft: 'auto', background: 'none', border: 'none', color: 'var(--muted2)', cursor: 'pointer', padding: 0, minWidth: 44, minHeight: 44, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
          >
            <XIcon size={14} />
          </button>
        </div>

        <div style={{ padding: '13px 14px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <div id="report-reason-label" style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>
              Motif du signalement
            </div>
            <div role="radiogroup" aria-labelledby="report-reason-label" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {REPORT_REASONS.map((r) => {
                const on = reason === r;
                const i = REPORT_REASONS.indexOf(r);
                return (
                  <button
                    key={r}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    tabIndex={on || (!reason && i === 0) ? 0 : -1}
                    onClick={() => setReason(r)}
                    onKeyDown={(e) => {
                      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
                      if (!step) return;
                      e.preventDefault();
                      const next = REPORT_REASONS[(i + step + REPORT_REASONS.length) % REPORT_REASONS.length];
                      setReason(next);
                      (e.currentTarget.parentElement?.children[REPORT_REASONS.indexOf(next)] as HTMLElement).focus();
                    }}
                    style={{ display: 'flex', alignItems: 'center', gap: 9, minHeight: 44, padding: '0 10px', border: '1px solid var(--line)', borderRadius: 4, background: on ? 'var(--surface2)' : 'none', color: 'inherit', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, textAlign: 'left' }}
                  >
                    <span aria-hidden="true" style={{ width: 14, height: 14, flex: 'none', borderRadius: 4, ...(on ? { background: 'var(--red)' } : { border: '1px solid var(--ink)' }) }} />
                    {REPORT_REASON_LABEL[r]}
                  </button>
                );
              })}
            </div>
          </div>
          <label style={{ fontSize: 12, fontWeight: 700, display: 'flex', flexDirection: 'column', gap: 6 }}>
            Détails (facultatif)
            <textarea
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              maxLength={REPORT_DETAILS_MAX}
              rows={3}
              style={{ font: 'inherit', fontWeight: 400, fontSize: 13, padding: 9, border: '1px solid var(--line)', borderRadius: 4, background: 'var(--surface)', color: 'inherit', resize: 'vertical' }}
            />
          </label>
          {error && (
            <p role="alert" style={{ fontSize: 12, color: 'var(--red-text)', fontWeight: 700, margin: 0 }}>
              {error}
            </p>
          )}
        </div>

        <div style={{ display: 'flex', gap: 7, padding: '11px 14px', borderTop: '1px solid var(--line)', background: 'var(--surface2)' }}>
          <button type="button" onClick={onClose} className="ep-btn-secondary" style={footerBtn}>
            Annuler
          </button>
          <button type="button" onClick={() => void submit()} disabled={pending} className="ep-btn-primary" style={footerBtn}>
            {pending ? 'Envoi…' : 'Envoyer le signalement'}
          </button>
        </div>
      </div>
    </div>
  );
}
