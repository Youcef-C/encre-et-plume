'use client';

// AD-12 « Finances »: what every sub-view shares. Money is always shown with its cents and its currency (« 12,50 € »);
// statuses are text in the MR-7 pill classes; every money action goes through ONE confirmation dialog that restates
// the amount and the target, asks for the motif and carries a fresh idempotency key per opening (a retried click
// replays the first answer server-side, never a second refund).
import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import Link from 'next/link';
import {
  FINANCE_REASON_MAX,
  FINANCE_TIMELINE_LABEL,
  FINANCE_TX_STATUS_LABEL,
  type FinanceActionResult,
  type FinanceTimelineEntry,
  type FinanceTxStatus,
} from '@encre-et-plume/shared';
import { apiErrorMessage } from '../../../lib/apiError';
import { useModalDialog } from '../../../lib/useModalDialog';
import Parts from '../../Parts';
import '../../revenus/revenus.css';

/** A person in a finance row: a link to their financial summary, or plain text for an erased account (F-14: it has none). */
export function PersonLink({ id, name, deleted, style }: { id: string; name: string; deleted?: boolean; style?: CSSProperties }) {
  if (deleted) return <span style={style}>{name}</span>;
  return (
    <Link href={`/admin/finances/utilisateurs/${id}`} style={style}>
      {name}
    </Link>
  );
}

/** « 12,50 € », « -3,00 € »: always the cents, always the currency. */
export const euros = (cents: number) => `${(cents / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
export const fmtDay = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
export const fmtTime = (iso: string) => new Date(iso).toLocaleString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** « 12,5 » / « 12,50 » / « -3 » → cents; null when it is not an amount (more than 2 decimals, letters...). */
export function parseEuros(raw: string, allowNegative = false): number | null {
  const s = raw.trim().replace(/\s/g, '').replace('€', '').replace(',', '.');
  const re = allowNegative ? /^[-+]?\d+(\.\d{1,2})?$/ : /^\+?\d+(\.\d{1,2})?$/;
  if (!re.test(s)) return null;
  return Math.round(Number(s) * 100);
}

/**
 * A fresh key per confirmation. `crypto.randomUUID` exists only in a secure context (HTTPS, localhost): elsewhere, a v4
 * UUID from `crypto.getRandomValues` (RFC 4122: version and variant bits set).
 */
export function newIdempotencyKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Badges and lists listen for it: a decision changes the queues. */
export const FINANCE_CHANGED = 'ep:finance-changed';
export const financeChanged = () => window.dispatchEvent(new Event(FINANCE_CHANGED));

const STATUS_CLASS: Partial<Record<FinanceTxStatus, string>> = {
  succeeded: 'ep-pay-status ep-pay-status--paid',
  held: 'ep-pay-status ep-pay-status--failed',
  failed: 'ep-pay-status ep-pay-status--failed',
  refunded: 'ep-pay-status ep-pay-status--refunded',
  partially_refunded: 'ep-pay-status ep-pay-status--refunded',
};
export function TxStatus({ status }: { status: FinanceTxStatus }) {
  return <span className={STATUS_CLASS[status] ?? 'ep-pay-status'}>{FINANCE_TX_STATUS_LABEL[status]}</span>;
}

/** A plain pill for any other state (« Versements gelés », « Preuves requises »...). */
export function Pill({ children, strong }: { children: ReactNode; strong?: boolean }) {
  return <span className={strong ? 'ep-pay-status ep-pay-status--paid' : 'ep-pay-status'}>{children}</span>;
}

/** A row's history, oldest first: what happened, the amount, the note, and the admin who acted. */
export function Timeline({ entries, label = 'Historique' }: { entries: FinanceTimelineEntry[]; label?: string }) {
  if (!entries.length) return <p style={{ color: 'var(--muted)', margin: 0 }}>Aucun événement.</p>;
  return (
    <ol aria-label={label} style={{ listStyle: 'none', margin: 0, padding: 0, borderLeft: '2px solid var(--line)' }}>
      {entries.map((e, i) => (
        <li key={`${e.at}-${e.kind}-${i}`} style={{ padding: '4px 0 8px 12px', fontSize: 13, lineHeight: 1.45, overflowWrap: 'anywhere' }}>
          <div style={{ color: 'var(--muted2)', fontSize: 12 }}>{fmtTime(e.at)}</div>
          <Parts items={[FINANCE_TIMELINE_LABEL[e.kind], e.amountCents !== null ? euros(e.amountCents) : null, e.actor ? `par ${e.actor}` : null]} />
          {e.note && <div style={{ color: 'var(--muted)' }}>{e.note}</div>}
        </li>
      ))}
    </ol>
  );
}

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <nav aria-label="Pagination" style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 14, flexWrap: 'wrap' }}>
      <button type="button" className="ep-btn-secondary" disabled={page <= 1} onClick={() => onPage(page - 1)} style={{ minHeight: 44, padding: '0 16px' }}>
        Précédent
      </button>
      <span style={{ fontSize: 13, color: 'var(--muted)' }}>
        Page {page} sur {pages}
      </span>
      <button type="button" className="ep-btn-secondary" disabled={page >= pages} onClick={() => onPage(page + 1)} style={{ minHeight: 44, padding: '0 16px' }}>
        Suivant
      </button>
    </nav>
  );
}

/** The loading, error and empty states every list shares. */
export function ListState({ state, empty, retry, label }: { state: 'loading' | 'error' | 'empty'; empty: string; retry: () => void; label: string }) {
  if (state === 'loading') {
    return (
      <div role="status" aria-busy="true" aria-label={`Chargement : ${label}`} className="ep-skeleton-delayed ep-card" style={{ overflow: 'hidden' }}>
        {[1, 2, 3].map((i) => (
          <div key={i} aria-hidden="true" style={{ height: 52, borderBottom: '1px solid var(--line)', background: 'var(--surface2)', opacity: 0.5 + i * 0.1 }} />
        ))}
      </div>
    );
  }
  return (
    <div className="ep-card" style={{ padding: 17 }}>
      {state === 'error' ? (
        <>
          <p style={{ color: 'var(--red-text)', fontWeight: 700, margin: '0 0 10px' }}>Impossible de charger : {label}.</p>
          <button type="button" className="ep-btn-secondary" onClick={retry} style={{ minHeight: 44, padding: '0 16px' }}>
            Réessayer
          </button>
        </>
      ) : (
        <p style={{ margin: 0, color: 'var(--muted)', fontWeight: 500 }}>{empty}</p>
      )}
    </div>
  );
}

export interface ActionInput {
  amountCents?: number;
  reason: string;
  idempotencyKey: string;
}

export interface FinanceActionDialogProps {
  title: string;
  /** What is about to happen, restated: the target and the amount (« Rembourser 12,50 € à Léa Bernard »). */
  lines: ReactNode[];
  confirmLabel: string;
  intent: 'danger' | 'primary' | 'success';
  /** An amount field: `max` caps it (the un-refunded remainder), `signed` allows a negative adjustment; `preview` restates its effect. */
  amount?: { label: string; max?: number; required?: boolean; signed?: boolean; hint?: string; preview?: (cents: number) => ReactNode };
  /** The motif's label; optional only where the story says so (an approval's note). */
  reasonLabel?: string;
  reasonOptional?: boolean;
  onConfirm: (input: ActionInput) => Promise<FinanceActionResult | unknown>;
  onClose: () => void;
}

/**
 * The confirmation every money action goes through: restated target and amount, a motif, the error in place. The
 * idempotency key is made once per opening, so a double click or a retry after a lost answer is the same action.
 */
export function FinanceActionDialog({ title, lines, confirmLabel, intent, amount, reasonLabel = 'Motif', reasonOptional, onConfirm, onClose }: FinanceActionDialogProps) {
  const [key] = useState(newIdempotencyKey);
  const [rawAmount, setRawAmount] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useModalDialog(dialogRef, onClose, busy, cancelRef);
  const titleId = useRef(`fin-dialog-${Math.random().toString(36).slice(2)}`).current;

  const submit = async () => {
    let amountCents: number | undefined;
    if (amount && (rawAmount.trim() || amount.required)) {
      const cents = parseEuros(rawAmount, amount.signed);
      if (cents === null || cents === 0) return setError('Saisissez un montant en euros, par exemple 12,50.');
      if (amount.max !== undefined && Math.abs(cents) > amount.max) return setError(`Le montant ne peut pas dépasser ${euros(amount.max)}.`);
      amountCents = cents;
    }
    if (!reasonOptional && !reason.trim()) return setError(`${reasonLabel} est obligatoire.`);
    setError(null);
    setBusy(true);
    try {
      await onConfirm({ amountCents, reason: reason.trim(), idempotencyKey: key });
    } catch (e) {
      setError(apiErrorMessage(e));
      setBusy(false);
    }
  };

  const btn = intent === 'danger' ? 'ep-btn-danger' : intent === 'success' ? 'ep-btn-success' : 'ep-btn-primary';
  return (
    <>
      <div aria-hidden="true" onClick={() => !busy && onClose()} style={{ position: 'fixed', inset: 0, background: 'rgba(22, 19, 15, 0.65)', zIndex: 80 }} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy}
        style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 81, width: 'min(460px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 32px)', display: 'flex', flexDirection: 'column', background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 4 }}
      >
        <h3 id={titleId} style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 16, letterSpacing: '.06em', textTransform: 'uppercase', margin: 0, padding: '16px 18px 10px' }}>
          {title}
        </h3>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}
        >
          <div style={{ overflowY: 'auto', padding: '0 18px 12px', fontSize: 14, lineHeight: 1.5 }}>
            {lines.map((l, i) => (
              <p key={i} style={{ margin: '0 0 8px', overflowWrap: 'anywhere' }}>
                {l}
              </p>
            ))}
            {amount && (
              <label style={{ display: 'block', margin: '10px 0' }}>
                <span style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>{amount.label}</span>
                <input className="ep-input" inputMode="decimal" autoComplete="off" value={rawAmount} onChange={(e) => setRawAmount(e.target.value)} style={{ width: '100%', minHeight: 44 }} />
                {amount.hint && <span style={{ display: 'block', fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>{amount.hint}</span>}
              </label>
            )}
            {amount?.preview && parseEuros(rawAmount, amount.signed) ? (
              <p aria-live="polite" style={{ margin: '0 0 8px', fontWeight: 700 }}>
                {amount.preview(parseEuros(rawAmount, amount.signed)!)}
              </p>
            ) : null}
            <label style={{ display: 'block', margin: '10px 0 0' }}>
              <span style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
                {reasonLabel}
                {reasonOptional ? ' (facultatif)' : ''}
              </span>
              <textarea className="ep-input" value={reason} maxLength={FINANCE_REASON_MAX} rows={3} onChange={(e) => setReason(e.target.value)} style={{ width: '100%', resize: 'vertical' }} />
            </label>
            {error && (
              <p role="alert" style={{ color: 'var(--red-text)', fontWeight: 700, margin: '10px 0 0' }}>
                {error}
              </p>
            )}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap', padding: '12px 18px 16px', borderTop: '1px solid var(--line)' }}>
            <button ref={cancelRef} type="button" className="ep-btn-secondary" disabled={busy} onClick={onClose} style={{ minHeight: 44, padding: '0 16px' }}>
              Annuler
            </button>
            <button type="submit" className={btn} disabled={busy} style={{ minHeight: 44, padding: '0 16px' }}>
              {busy ? 'Enregistrement en cours' : confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
