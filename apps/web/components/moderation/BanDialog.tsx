'use client';

// AD-6: the ban flow, shared by the « Utilisateurs » console, the admin bars of the work page, the illustration
// viewer and the profile. Reason required, the context of the entry point shown, a person to choose when the
// surface has several, banning an admin needs an explicit confirmation. The API is the authority (admin only,
// last admin, self): the account role here only decides what to show.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BAN_REASON_MAX, type AccountSummary, type BanContext } from '@encre-et-plume/shared';
import { banUser } from '../../lib/api';
import { useModalDialog } from '../../lib/useModalDialog';
import OnBrandCheckbox from '../form/OnBrandCheckbox';
import OnBrandSelect from '../form/OnBrandSelect';
import Spinner from '../Spinner';
import Toast from '../Toast';

const TOAST_MS = 4000;
const CONTEXT_LABEL: Record<BanContext, string> = { profil: 'profil', oeuvre: 'œuvre', illustration: 'illustration' };

export interface BanCandidate {
  id: string;
  name: string;
  isAdmin?: boolean;
}

/** Only an admin bans (the staff bar is also shown to the rédaction, who never see this button). */
export const canBan = (account: AccountSummary | null) => account?.role === 'admin';

export function useBan(context: BanContext, onDone?: () => void) {
  const [target, setTarget] = useState<{ candidates: BanCandidate[]; sourceId: string } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const say = (message: string) => {
    setToast(message);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), TOAST_MS);
  };

  const element = (
    <>
      {target && (
        <BanDialog
          candidates={target.candidates}
          context={context}
          sourceId={target.sourceId}
          onCancel={() => setTarget(null)}
          onDone={(name) => {
            setTarget(null);
            say(`Le compte de ${name} est banni.`);
            onDone?.();
          }}
          onError={say}
        />
      )}
      <Toast message={toast} />
    </>
  );
  return { open: (candidates: BanCandidate[], sourceId: string) => candidates.length && setTarget({ candidates, sourceId }), element };
}

function BanDialog({ candidates, context, sourceId, onCancel, onDone, onError }: {
  candidates: BanCandidate[];
  context: BanContext;
  sourceId: string;
  onCancel: () => void;
  onDone: (name: string) => void;
  onError: (m: string) => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [pick, setPick] = useState(candidates[0].id);
  const [reason, setReason] = useState('');
  const [needReason, setNeedReason] = useState(false);
  const [confirmAdmin, setConfirmAdmin] = useState(false);
  const [adminAsked, setAdminAsked] = useState(false); // the surface does not know the role: the API says when it is an admin
  const [busy, setBusy] = useState(false);
  useModalDialog(dialogRef, onCancel, busy, cancelRef);

  const user = candidates.find((c) => c.id === pick) ?? candidates[0];
  const isAdmin = !!user.isAdmin || adminAsked;
  const submit = async () => {
    if (busy) return;
    if (!reason.trim()) return setNeedReason(true);
    if (isAdmin && !confirmAdmin) return;
    setBusy(true);
    try {
      await banUser(user.id, { reason: reason.trim(), sourceContext: context, sourceId, confirmAdmin: isAdmin || undefined });
      onDone(user.name);
    } catch (err) {
      const message = (err as { message?: string }).message ?? 'Le bannissement a échoué.';
      if (message.includes('confirmation explicite')) setAdminAsked(true); // shows the elevation checkbox, nothing is lost
      else onError(message);
      setBusy(false);
    }
  };

  // Portalled: an ancestor with a filter or a transform would otherwise capture the fixed overlay.
  return createPortal(
    <>
      <div aria-hidden="true" onClick={() => !busy && onCancel()} style={{ position: 'fixed', inset: 0, background: 'rgba(22, 19, 15, 0.65)', zIndex: 60 }} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ban-title"
        aria-busy={busy}
        style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 61, width: 'min(460px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 32px)', overflowY: 'auto', background: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--line)', borderRadius: 4, padding: 18 }}
      >
        <h3 id="ban-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 14, letterSpacing: '.1em', textTransform: 'uppercase', margin: '0 0 10px' }}>
          Bannir ce compte
        </h3>
        {candidates.length > 1 && (
          <div style={{ marginBottom: 12 }}>
            <label htmlFor="ban-who" style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
              Compte à bannir
            </label>
            <OnBrandSelect id="ban-who" value={pick} onChange={(e) => { setPick(e.target.value); setConfirmAdmin(false); setAdminAsked(false); }} style={{ minHeight: 44, width: '100%' }}>
              {candidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </OnBrandSelect>
          </div>
        )}
        <p style={{ fontSize: 14, lineHeight: 1.5, margin: '0 0 6px' }}>
          {user.name} ne pourra plus se connecter, ses sessions s&apos;arrêtent tout de suite et ses contenus publics (œuvres, illustrations, commentaires, avis) sont masqués. La personne est prévenue par e-mail avec le motif.
        </p>
        <p style={{ fontSize: 13, color: 'var(--muted)', margin: '0 0 12px' }}>Contexte : {CONTEXT_LABEL[context]}</p>
        <label htmlFor="ban-reason" style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
          Motif du bannissement
        </label>
        <textarea
          id="ban-reason"
          className="ep-input"
          rows={4}
          maxLength={BAN_REASON_MAX}
          value={reason}
          aria-invalid={needReason}
          aria-describedby={needReason ? 'ban-reason-err' : undefined}
          onChange={(e) => setReason(e.target.value)}
          style={{ width: '100%', resize: 'vertical' }}
        />
        {needReason && (
          <p id="ban-reason-err" role="alert" style={{ color: 'var(--red-text)', fontSize: 13, margin: '4px 0 0' }}>
            Indiquez le motif du bannissement.
          </p>
        )}
        {isAdmin && (
          <div style={{ marginTop: 12 }}>
            <OnBrandCheckbox checked={confirmAdmin} onChange={(e) => setConfirmAdmin(e.target.checked)} label="Je confirme vouloir bannir un compte admin" />
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 16 }}>
          {busy && (
            <span role="status" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginRight: 'auto', fontSize: 13, color: 'var(--muted)' }}>
              <Spinner /> Bannissement en cours
            </span>
          )}
          <button ref={cancelRef} type="button" className="ep-btn-secondary" disabled={busy} onClick={onCancel} style={{ minHeight: 44, padding: '0 16px' }}>
            Annuler
          </button>
          <button type="button" className="ep-btn-danger" disabled={busy || (isAdmin && !confirmAdmin)} onClick={() => void submit()} style={{ minHeight: 44, padding: '0 16px' }}>
            Bannir
          </button>
        </div>
      </div>
    </>,
    document.body,
  );
}
