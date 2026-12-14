'use client';

// AD-13: one account's sanction history (append-only, newest first) with the early lift for what is still active.
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { APPEAL_STATUS_LABEL, SANCTION_REASON_MAX, type AdminSanctionDto, type AdminUser } from '@encre-et-plume/shared';
import { getUserSanctions, liftSanction } from '../../lib/api';
import { fmtDateTime, levelWithDuration } from '../../lib/sanctions';
import { useFetchState } from '../../lib/useFetchState';
import { useModalDialog } from '../../lib/useModalDialog';
import Spinner from '../Spinner';

function stateLabel(s: AdminSanctionDto): string {
  if (s.liftedAt) return `Levée le ${fmtDateTime(s.liftedAt)}${s.liftedByName ? ` par ${s.liftedByName}` : ''}`;
  if (s.level === 'warning') return s.acknowledgedAt ? 'Prise en compte' : 'En attente de prise en compte';
  return s.active ? 'Active' : 'Terminée';
}

export default function SanctionHistoryDialog({ user, onClose, onChanged }: { user: AdminUser; onClose: () => void; onChanged: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const { state, data, retry } = useFetchState(() => getUserSanctions(user.id), [user.id]);
  const [more, setMore] = useState<{ items: AdminSanctionDto[]; nextCursor: string | null } | null>(null);
  const [lifting, setLifting] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [needReason, setNeedReason] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useModalDialog(dialogRef, onClose, busy, closeRef);

  const lift = async (id: string) => {
    if (busy) return;
    if (!reason.trim()) return setNeedReason(true);
    setBusy(true);
    setError(null);
    try {
      await liftSanction(id, reason.trim());
      setLifting(null);
      setReason('');
      setMore(null);
      retry();
      onChanged();
    } catch (err) {
      setError((err as { message?: string }).message ?? 'La levée a échoué.');
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <>
      <div aria-hidden="true" onClick={() => !busy && onClose()} style={{ position: 'fixed', inset: 0, background: 'rgba(22, 19, 15, 0.65)', zIndex: 60 }} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="sanction-history-title"
        style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 61, width: 'min(560px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 32px)', overflowY: 'auto', background: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--line)', borderRadius: 4, padding: 18 }}
      >
        <h3 id="sanction-history-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 14, letterSpacing: '.1em', textTransform: 'uppercase', margin: '0 0 10px' }}>
          Sanctions de {user.displayName}
        </h3>
        {state === 'error' ? (
          <p role="alert" style={{ color: 'var(--red-text)', fontWeight: 700 }}>
            Impossible de charger l&apos;historique.{' '}
            <button type="button" className="ep-btn-secondary" onClick={retry} style={{ minHeight: 44, padding: '0 16px' }}>
              Réessayer
            </button>
          </p>
        ) : state === 'loading' || !data ? (
          <p role="status" aria-busy="true" style={{ color: 'var(--muted)' }}>
            Chargement de l&apos;historique
          </p>
        ) : data.items.length === 0 ? (
          <p style={{ color: 'var(--muted)' }}>Aucune sanction pour ce compte.</p>
        ) : (
          <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {[...data.items, ...(more?.items ?? [])].map((s) => (
              <li key={s.id} style={{ borderTop: '1px solid var(--line)', padding: '12px 0' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', fontWeight: 700, fontSize: 14 }}>
                  <span>{levelWithDuration(s.level, s.startsAt, s.endsAt)}</span>
                  <span style={{ color: s.active ? 'var(--red-text)' : 'var(--muted)' }}>{stateLabel(s)}</span>
                </div>
                <p style={{ margin: '4px 0', fontSize: 13, overflowWrap: 'anywhere' }}>{s.reason}</p>
                <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)' }}>
                  {fmtDateTime(s.startsAt)}
                  {s.actorName ? `, par ${s.actorName}` : ''}
                  {s.endsAt && s.level === 'suspension' ? `, jusqu'au ${fmtDateTime(s.endsAt)}` : ''}
                </p>
                {s.liftReason && <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--muted)', overflowWrap: 'anywhere' }}>Motif de la levée : {s.liftReason}</p>}
                {s.appeal && (
                  <p style={{ margin: '4px 0 0', fontSize: 12, overflowWrap: 'anywhere' }}>
                    <b>Appel : {APPEAL_STATUS_LABEL[s.appeal.status]}.</b> {s.appeal.decisionNote ?? ''}
                  </p>
                )}
                {s.active && !s.liftedAt && (
                  <div style={{ marginTop: 8 }}>
                    {lifting === s.id ? (
                      <>
                        <label htmlFor={`lift-${s.id}`} style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
                          Motif de la levée
                        </label>
                        <textarea id={`lift-${s.id}`} className="ep-input" rows={2} maxLength={SANCTION_REASON_MAX} value={reason} aria-invalid={needReason} onChange={(e) => setReason(e.target.value)} style={{ width: '100%', resize: 'vertical' }} />
                        {needReason && (
                          <p role="alert" style={{ color: 'var(--red-text)', fontSize: 13, margin: '4px 0 0' }}>
                            Indiquez le motif de la levée.
                          </p>
                        )}
                        <div style={{ display: 'flex', gap: 10, marginTop: 8, flexWrap: 'wrap' }}>
                          <button type="button" className="ep-btn-secondary" disabled={busy} onClick={() => { setLifting(null); setNeedReason(false); }} style={{ minHeight: 44, padding: '0 16px' }}>
                            Annuler
                          </button>
                          <button type="button" className="ep-btn-success" disabled={busy} aria-label={`Confirmer la levée pour ${user.displayName}`} onClick={() => void lift(s.id)} style={{ minHeight: 44, padding: '0 16px' }}>
                            {busy ? <><Spinner /> Levée en cours</> : 'Lever la sanction'}
                          </button>
                        </div>
                      </>
                    ) : (
                      <button type="button" className="ep-btn-secondary" aria-label={`Lever la sanction de ${user.displayName}`} onClick={() => { setLifting(s.id); setReason(''); }} style={{ minHeight: 44, padding: '0 16px' }}>
                        Lever
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
        {data && (more ? more.nextCursor : data.nextCursor) && (
          <button
            type="button"
            className="ep-btn-secondary"
            onClick={() => void getUserSanctions(user.id, (more ? more.nextCursor : data.nextCursor)!).then((r) => setMore({ items: [...(more?.items ?? []), ...r.items], nextCursor: r.nextCursor }))}
            style={{ minHeight: 44, padding: '0 16px', marginTop: 8 }}
          >
            Voir plus
          </button>
        )}
        {error && (
          <p role="alert" style={{ color: 'var(--red-text)', fontSize: 13 }}>
            {error}
          </p>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}>
          <button ref={closeRef} type="button" className="ep-btn-secondary" disabled={busy} onClick={onClose} style={{ minHeight: 44, padding: '0 16px' }}>
            Fermer
          </button>
        </div>
      </div>
    </>,
    document.body,
  );
}
