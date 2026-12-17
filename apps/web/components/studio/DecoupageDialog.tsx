'use client';

// Studio 1B « Découper depuis le scénario du chapitre » (the « ＋ » card's menu): « Découper » lit la prose
// du chapitre et propose une planche par bloc. The redesign draws the menu row, not the proposal: this is
// the nearest Studio pattern (SnapshotConfirmModal's portal + overlay idiom), an induced deviation. The
// server re-reads the scenario on « Créer » under a chapter lock: the list shown is a proposal, sent back
// as its revision (a stale one is refused with a 409, and the fresh proposal is shown) with one
// idempotency key per dialog, so a double click or a retried request never cuts twice.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DecoupageProposal } from '@encre-et-plume/shared';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { applyDecoupage, getDecoupage } from '../../lib/api';
import { useScrollLock } from '../../lib/useScrollLock';
import { newIdempotencyKey } from '../../lib/idempotency';

const pad = (n: number) => String(n).padStart(2, '0');

export default function DecoupageDialog({
  chapterId,
  firstNumber,
  scenarioHref,
  onDone,
  onClose,
}: {
  chapterId: string;
  /** The number the first new planche takes (after the chapter's last, a double counting two). */
  firstNumber: number;
  scenarioHref: string;
  onDone: () => void;
  onClose: () => void;
}) {
  useScrollLock();
  const [proposal, setProposal] = useState<DecoupageProposal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const key = useRef(newIdempotencyKey()).current;
  const blocks = proposal?.blocks ?? null;

  const load = useCallback(
    () =>
      getDecoupage(chapterId)
        .then(setProposal)
        .catch(() => setError("Le scénario du chapitre n'a pas pu être lu. Réessayez.")),
    [chapterId],
  );
  useEffect(() => {
    cancelRef.current?.focus();
    void load();
  }, [load]);

  async function create() {
    if (!proposal) return;
    setBusy(true);
    setError(null);
    try {
      await applyDecoupage(chapterId, { revision: proposal.revision, key });
      onDone();
    } catch (e) {
      const err = e as { status?: number; message?: string };
      setError(err?.message ?? "L'action n'a pas abouti. Réessayez.");
      if (err?.status === 409) await load(); // the scenario or the chapter moved on: show what is true now
      setBusy(false);
    }
  }

  if (typeof document === 'undefined') return null;
  const n = blocks?.length ?? 0;

  return createPortal(
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{ position: 'fixed', inset: 0, zIndex: 80, background: 'rgba(22,19,15,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Découper le scénario"
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
        style={{ width: 520, maxWidth: '100%', maxHeight: '90vh', display: 'flex', flexDirection: 'column', background: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--line)', borderRadius: 4, padding: 20, boxSizing: 'border-box', gap: 12 }}
      >
        <div style={{ fontFamily: 'var(--font-display)', fontSize: 18, textTransform: 'uppercase' }}>Découper le scénario</div>
        {blocks === null && !error && (
          <p aria-busy="true" style={{ margin: 0, fontSize: 12, color: 'var(--muted)' }}>
            Lecture du scénario…
          </p>
        )}
        {blocks && n === 0 && (
          <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)', lineHeight: 1.5 }}>
            Le scénario du chapitre est vide : écrivez-le avant de le découper.
          </p>
        )}
        {blocks && n > 0 && (
          <>
            <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)', lineHeight: 1.5 }}>
              Une planche par bloc du scénario, ajoutée{n > 1 ? 's' : ''} à la fin du chapitre à l&apos;étape Scénario.
            </p>
            <ol style={{ listStyle: 'none', margin: 0, padding: 0, overflowY: 'auto', minHeight: 0, border: '1px solid var(--line)', borderRadius: 4 }}>
              {blocks.map((b, i) => (
                <li key={i} style={{ display: 'flex', gap: 10, padding: '8px 11px', fontSize: 12, lineHeight: 1.45, borderTop: i ? '1px solid var(--line)' : 'none' }}>
                  <b style={{ fontFamily: 'var(--font-display)', fontWeight: 400, flex: '0 0 auto' }}>{pad(firstNumber + i)}</b> <span style={{ color: 'var(--muted)', minWidth: 0 }}>{b}</span>
                </li>
              ))}
            </ol>
          </>
        )}
        {error && (
          <div role="alert" style={{ fontSize: 12, color: 'var(--red-text)', fontWeight: 700 }}>
            {error}
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap', alignItems: 'center' }}>
          {blocks && n === 0 && (
            <Link href={scenarioHref} className="ep-btn-secondary" style={{ padding: '9px 16px', minHeight: 40, textDecoration: 'none', marginRight: 'auto' }}>
              Ouvrir le scénario
            </Link>
          )}
          <button ref={cancelRef} type="button" onClick={onClose} className="ep-btn-secondary" style={{ padding: '9px 16px', minHeight: 40 }}>
            Annuler
          </button>
          {n > 0 && (
            <button type="button" disabled={busy} aria-busy={busy || undefined} onClick={() => void create()} className="ep-btn-success" style={{ padding: '9px 16px', minHeight: 40 }}>
              Créer {n} planche{n > 1 ? 's' : ''}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
