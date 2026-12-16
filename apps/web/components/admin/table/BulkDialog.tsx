'use client';

// AD-1: the confirmation dialog of a bulk action. Runs the server bulk call, then lists what failed
// (the server reports per id and never stops at the first failure); « Fermer » clears the selection.
import { useRef, useState, type ReactNode } from 'react';
import type { AdminBulkResult } from '@encre-et-plume/shared';
import { useModalDialog } from '../../../lib/useModalDialog';

export default function BulkDialog(props: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  intent: 'success' | 'danger' | 'primary';
  /** A required free-text reason sent with the action. */
  reason?: { label: string; max: number };
  run: (reason: string) => Promise<AdminBulkResult>;
  labelOf: (id: string) => string;
  /** Called once the dialog is over (cancelled with `false`, finished with `true`). */
  onClose: (changed: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [reason, setReason] = useState('');
  const [needReason, setNeedReason] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AdminBulkResult | null>(null);
  const close = () => props.onClose(result !== null);
  useModalDialog(ref, close, busy);

  const submit = async () => {
    if (busy) return;
    if (props.reason && !reason.trim()) return setNeedReason(true);
    setNeedReason(false);
    setBusy(true);
    setError(null);
    try {
      const r = await props.run(reason.trim());
      if (r.failed.length === 0) return props.onClose(true);
      setResult(r);
    } catch (err) {
      setError((err as { message?: string }).message ?? "L'action a échoué.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div aria-hidden="true" onClick={() => !busy && close()} style={{ position: 'fixed', inset: 0, background: 'rgba(22, 19, 15, 0.65)', zIndex: 60 }} />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="bulk-dialog-title"
        aria-busy={busy}
        style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 61, width: 'min(480px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 32px)', display: 'flex', flexDirection: 'column', background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 4 }}
      >
        <h3 id="bulk-dialog-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 14, letterSpacing: '.1em', textTransform: 'uppercase', padding: '16px 18px 10px', margin: 0 }}>
          {props.title}
        </h3>
        <div style={{ overflowY: 'auto', padding: '0 18px 10px', fontSize: 14, lineHeight: 1.5 }}>
          {result ? (
            <>
              <p role="status" style={{ margin: '0 0 8px' }}>
                {result.done} traité{result.done > 1 ? 's' : ''}, {result.failed.length} en échec.
              </p>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {result.failed.map((f) => (
                  <li key={f.id} style={{ overflowWrap: 'anywhere' }}>
                    <b>{props.labelOf(f.id)}</b> : {f.reason}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <>
              {props.children}
              {props.reason && (
                <>
                  <label htmlFor="bulk-reason" style={{ display: 'block', fontSize: 12, fontWeight: 700, margin: '10px 0 4px' }}>
                    {props.reason.label}
                  </label>
                  <textarea
                    id="bulk-reason"
                    className="ep-input"
                    rows={3}
                    maxLength={props.reason.max}
                    value={reason}
                    aria-invalid={needReason}
                    onChange={(e) => setReason(e.target.value)}
                    style={{ width: '100%', resize: 'vertical' }}
                  />
                  {needReason && (
                    <p role="alert" style={{ color: 'var(--red-text)', fontSize: 13, margin: '4px 0 0' }}>
                      Ce champ est obligatoire.
                    </p>
                  )}
                </>
              )}
              {error && (
                <p role="alert" style={{ color: 'var(--red-text)', fontSize: 13, margin: '8px 0 0' }}>
                  {error}
                </p>
              )}
            </>
          )}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap', padding: '10px 18px 16px', borderTop: '1px solid var(--line)' }}>
          {result ? (
            <button type="button" className="ep-btn-secondary" onClick={close} style={{ minHeight: 44, padding: '0 16px' }}>
              Fermer
            </button>
          ) : (
            <>
              <button type="button" className="ep-btn-secondary" disabled={busy} onClick={close} style={{ minHeight: 44, padding: '0 16px' }}>
                Annuler
              </button>
              <button type="button" className={`ep-btn-${props.intent}`} aria-disabled={busy} onClick={() => void submit()} style={{ minHeight: 44, padding: '0 16px' }}>
                {props.confirmLabel}
              </button>
            </>
          )}
        </div>
      </div>
    </>
  );
}
