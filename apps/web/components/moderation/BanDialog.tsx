'use client';

// AD-6 + AD-13: the sanction flow (Avertissement, Suspension temporaire, Bannissement définitif), shared by the « Utilisateurs » console, the admin bars of the work page, the illustration
// viewer and the profile. Reason required, the context of the entry point shown, a person to choose when the
// surface has several, banning an admin needs an explicit confirmation. The API is the authority (admin only,
// last admin, self): the account role here only decides what to show.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  SANCTION_LEVELS,
  SANCTION_LEVEL_LABEL,
  SANCTION_REASON_MAX,
  SUSPENSION_DURATIONS,
  SUSPENSION_DURATION_LABEL,
  type AccountSummary,
  type BanContext,
  type SanctionLevel,
} from '@encre-et-plume/shared';
import { banUser, sanctionUser } from '../../lib/api';
import { useModalDialog } from '../../lib/useModalDialog';
import OnBrandCheckbox from '../form/OnBrandCheckbox';
import OnBrandSelect from '../form/OnBrandSelect';
import Spinner from '../Spinner';
import Toast from '../Toast';

const TOAST_MS = 4000;
const done = (name: string, level: SanctionLevel, hours?: number) =>
  level === 'ban' ? `Le compte de ${name} est banni.` : level === 'warning' ? `Le compte de ${name} est averti.` : `Le compte de ${name} est suspendu pour ${SUSPENSION_DURATION_LABEL[hours ?? 0] ?? ''}.`;
export const CONSEQUENCE: Record<SanctionLevel, string> = {
  warning: 'Le compte reste actif : l’avertissement est conservé dans son historique et la personne est prévenue par e-mail avec le motif.',
  suspension: 'Le compte reste lisible mais ne peut plus publier, commenter, écrire ni payer jusqu’à la fin de la suspension. La personne est prévenue par e-mail avec le motif et peut faire appel.',
  ban: 'La personne ne pourra plus se connecter, ses sessions s’arrêtent tout de suite et ses contenus publics (œuvres, illustrations, commentaires, avis) sont masqués. Elle est prévenue par e-mail avec le motif et peut faire appel.',
};
const SUBMIT: Record<SanctionLevel, string> = { warning: 'Avertir', suspension: 'Suspendre', ban: 'Bannir' };
const BUSY: Record<SanctionLevel, string> = { warning: 'Envoi en cours', suspension: 'Suspension en cours', ban: 'Bannissement en cours' };
const CONTEXT_LABEL: Record<BanContext, string> = { profil: 'profil', oeuvre: 'œuvre', illustration: 'illustration' };

export interface BanCandidate {
  id: string;
  name: string;
  isAdmin?: boolean;
}

/** Only an admin sanctions from these entry points (the staff bar is also shown to the rédaction, who sanction from a report). */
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
          onDone={(name, level, h) => {
            setTarget(null);
            say(done(name, level, h));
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
  onDone: (name: string, level: SanctionLevel, hours?: number) => void;
  onError: (m: string) => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [pick, setPick] = useState(candidates[0].id);
  const [level, setLevel] = useState<SanctionLevel>('warning');
  const [hours, setHours] = useState<number>(SUSPENSION_DURATIONS[1]);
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
    if (level === 'ban' && isAdmin && !confirmAdmin) return;
    setBusy(true);
    try {
      const base = { reason: reason.trim(), sourceContext: context, sourceId };
      if (level === 'ban') await banUser(user.id, { ...base, confirmAdmin: isAdmin || undefined });
      else await sanctionUser(user.id, { ...base, level, durationHours: level === 'suspension' ? hours : undefined });
      onDone(user.name, level, hours);
    } catch (err) {
      const message = (err as { message?: string }).message ?? 'La sanction a échoué.';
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
          Sanctionner ce compte
        </h3>
        {candidates.length > 1 && (
          <div style={{ marginBottom: 12 }}>
            <label htmlFor="ban-who" style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
              Compte à sanctionner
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
        <div style={{ marginBottom: 12 }}>
          <label htmlFor="sanction-level" style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
            Niveau de sanction
          </label>
          <OnBrandSelect id="sanction-level" value={level} onChange={(e) => setLevel(e.target.value as SanctionLevel)} style={{ minHeight: 44, width: '100%' }}>
            {SANCTION_LEVELS.map((l) => (
              <option key={l} value={l}>
                {SANCTION_LEVEL_LABEL[l]}
              </option>
            ))}
          </OnBrandSelect>
        </div>
        {level === 'suspension' && (
          <div style={{ marginBottom: 12 }}>
            <label htmlFor="sanction-duration" style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
              Durée de la suspension
            </label>
            <OnBrandSelect id="sanction-duration" value={String(hours)} onChange={(e) => setHours(Number(e.target.value))} style={{ minHeight: 44, width: '100%' }}>
              {SUSPENSION_DURATIONS.map((h) => (
                <option key={h} value={String(h)}>
                  {SUSPENSION_DURATION_LABEL[h]}
                </option>
              ))}
            </OnBrandSelect>
          </div>
        )}
        <p style={{ fontSize: 14, lineHeight: 1.5, margin: '0 0 6px' }}>
          {user.name} : {CONSEQUENCE[level]}
        </p>
        <p style={{ fontSize: 13, color: 'var(--muted)', margin: '0 0 12px' }}>Contexte : {CONTEXT_LABEL[context]}</p>
        <label htmlFor="ban-reason" style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
          Motif de la sanction
        </label>
        <textarea
          id="ban-reason"
          className="ep-input"
          rows={4}
          maxLength={SANCTION_REASON_MAX}
          value={reason}
          aria-invalid={needReason}
          aria-describedby={needReason ? 'ban-reason-err' : undefined}
          onChange={(e) => setReason(e.target.value)}
          style={{ width: '100%', resize: 'vertical' }}
        />
        {needReason && (
          <p id="ban-reason-err" role="alert" style={{ color: 'var(--red-text)', fontSize: 13, margin: '4px 0 0' }}>
            Indiquez le motif de la sanction.
          </p>
        )}
        {level === 'ban' && isAdmin && (
          <div style={{ marginTop: 12 }}>
            <OnBrandCheckbox checked={confirmAdmin} onChange={(e) => setConfirmAdmin(e.target.checked)} label="Je confirme vouloir bannir un compte admin" />
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 16 }}>
          {busy && (
            <span role="status" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginRight: 'auto', fontSize: 13, color: 'var(--muted)' }}>
              <Spinner /> {BUSY[level]}
            </span>
          )}
          <button ref={cancelRef} type="button" className="ep-btn-secondary" disabled={busy} onClick={onCancel} style={{ minHeight: 44, padding: '0 16px' }}>
            Annuler
          </button>
          <button type="button" className={level === 'warning' ? 'ep-btn-dark' : 'ep-btn-danger'} disabled={busy || (level === 'ban' && isAdmin && !confirmAdmin)} onClick={() => void submit()} style={{ minHeight: 44, padding: '0 16px' }}>
            {SUBMIT[level]}
          </button>
        </div>
      </div>
    </>,
    document.body,
  );
}
