'use client';

// AD-6: the shell of the users console's dialogs (role, sanction, lift), for one person or a selection: the run,
// then, when some rows were not processed, the per-row report before closing.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ADMIN_BULK_REASON_MAX, ADMIN_BULK_REASON_MIN, type AdminBulkResult, type AdminUserRow } from '@encre-et-plume/shared';
import { useModalDialog } from '../../../lib/useModalDialog';
import Spinner from '../../Spinner';

export interface BulkDialogProps {
  users: AdminUserRow[];
  onClose: () => void;
  onDone: (r: AdminBulkResult) => void;
}

const s = (n: number) => (n > 1 ? 's' : '');
/** « 2 comptes traités », « 1 compte traité, 1 non traité » */
export function bulkSummary(r: AdminBulkResult): string {
  const n = r.failed.length;
  return `${r.done} compte${s(r.done)} traité${s(r.done)}${n ? `, ${n} non traité${s(n)}` : ''}`;
}

export const reasonOk = (reason: string) => reason.trim().length >= ADMIN_BULK_REASON_MIN;

export const fieldLabel = { display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 } as const;
export const note = { fontSize: 13, lineHeight: 1.5, margin: '0 0 12px' } as const;
export const BAN_LIFT_WARNING = 'Lever un bannissement rétablit les contenus masqués et débloque l’adresse e-mail.';

export function ReasonField({ label, value, invalid, onChange }: { label: string; value: string; invalid: boolean; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} style={fieldLabel}>
        {label}
      </label>
      <textarea
        id={id}
        className="ep-input"
        rows={3}
        maxLength={ADMIN_BULK_REASON_MAX}
        value={value}
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-err` : undefined}
        onChange={(e) => onChange(e.target.value)}
        style={{ width: '100%', resize: 'vertical' }}
      />
      {invalid && (
        <p id={`${id}-err`} role="alert" style={{ color: 'var(--red-text)', fontSize: 13, margin: '4px 0 0' }}>
          Indiquez un motif de 3 caractères au moins.
        </p>
      )}
    </div>
  );
}

export default function BulkDialog({ title, users, submitLabel, intent, disabled, onSubmit, onClose, onDone, children }: BulkDialogProps & {
  title: string;
  submitLabel: string;
  intent: 'primary' | 'danger' | 'dark' | 'success';
  disabled?: boolean;
  /** undefined: the dialog's own validation stopped the run. */
  onSubmit: () => Promise<AdminBulkResult> | undefined;
  children: ReactNode;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const firstRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AdminBulkResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const close = () => (result ? onDone(result) : onClose());
  // Focus starts on Annuler (Enter is never a one-key sanction), then moves to Fermer on the report.
  useModalDialog(dialogRef, close, busy, firstRef);
  useEffect(() => {
    if (result) firstRef.current?.focus();
  }, [result]);

  const submit = async () => {
    if (busy) return;
    const run = onSubmit();
    if (!run) return;
    setBusy(true);
    setError(null);
    try {
      const r = await run;
      if (r.failed.length) setResult(r);
      else onDone(r);
    } catch (err) {
      setError((err as { message?: string }).message ?? 'L’action a échoué.');
    } finally {
      setBusy(false);
    }
  };

  const nameOf = (id: string) => users.find((u) => u.id === id)?.displayName ?? id;
  // Portalled: an ancestor with a filter or a transform would otherwise capture the fixed overlay.
  return createPortal(
    <>
      <div aria-hidden="true" onClick={() => !busy && close()} style={{ position: 'fixed', inset: 0, background: 'rgba(22, 19, 15, 0.65)', zIndex: 60 }} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy}
        style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 61, width: 'min(460px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 32px)', overflowY: 'auto', background: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--line)', borderRadius: 4, padding: 18 }}
      >
        <h3 id={titleId} style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 14, letterSpacing: '.1em', textTransform: 'uppercase', margin: '0 0 4px' }}>
          {title}
        </h3>
        <p style={{ fontSize: 13, fontWeight: 700, margin: '0 0 12px', overflowWrap: 'anywhere' }}>{users.length === 1 ? users[0].displayName : `${users.length} comptes sélectionnés`}</p>
        {result ? (
          <div role="status">
            <p style={{ fontSize: 14, fontWeight: 700, margin: '0 0 8px' }}>{bulkSummary(result)}</p>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.5 }}>
              {result.failed.map((f) => (
                <li key={f.id} style={{ overflowWrap: 'anywhere' }}>
                  <b>{nameOf(f.id)}</b> : {f.reason}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          children
        )}
        {error && (
          <p role="alert" style={{ color: 'var(--red-text)', fontSize: 13, margin: '12px 0 0' }}>
            {error}
          </p>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 16 }}>
          {result ? (
            <button ref={firstRef} type="button" className="ep-btn-secondary" onClick={close} style={{ minHeight: 44, padding: '0 16px' }}>
              Fermer
            </button>
          ) : (
            <>
              {busy && (
                <span role="status" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginRight: 'auto', fontSize: 13, color: 'var(--muted)' }}>
                  <Spinner /> En cours
                </span>
              )}
              <button ref={firstRef} type="button" className="ep-btn-secondary" disabled={busy} onClick={onClose} style={{ minHeight: 44, padding: '0 16px' }}>
                Annuler
              </button>
              <button type="button" className={`ep-btn-${intent}`} disabled={busy || disabled} onClick={() => void submit()} style={{ minHeight: 44, padding: '0 16px' }}>
                {submitLabel}
              </button>
            </>
          )}
        </div>
      </div>
    </>,
    document.body,
  );
}
