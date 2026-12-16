'use client';

// AD-6: lifting sanctions. One person: pick one of their active sanctions (a person can hold a warning, a
// suspension and a ban at once). A selection: pick a type, only active sanctions of that type are lifted.
import { useId, useState } from 'react';
import { SANCTION_LEVELS, SANCTION_LEVEL_LABEL, type AdminUserRow, type SanctionLevel } from '@encre-et-plume/shared';
import { bulkUsers, getUserSanctions, liftSanction } from '../../../lib/api';
import { fmtDay, levelWithDuration } from '../../../lib/sanctions';
import { useFetchState } from '../../../lib/useFetchState';
import OnBrandSelect from '../../form/OnBrandSelect';
import BulkDialog, { BAN_LIFT_WARNING, ReasonField, fieldLabel, note, reasonOk, type BulkDialogProps } from './BulkDialog';

const HELD: Record<SanctionLevel, [string, string]> = {
  warning: ['un avertissement actif', "d'avertissement actif"],
  suspension: ['une suspension active', 'de suspension active'],
  ban: ['un bannissement actif', 'de bannissement actif'],
};
/** « 2 personnes ont une suspension active » */
const holders = (n: number, t: SanctionLevel) =>
  n === 0 ? `Aucune personne sélectionnée n'a ${HELD[t][1]}` : n === 1 ? `1 personne a ${HELD[t][0]}` : `${n} personnes ont ${HELD[t][0]}`;

const Warning = () => <p style={{ ...note, fontWeight: 700, color: 'var(--red-text)' }}>{BAN_LIFT_WARNING}</p>;

export default function LiftDialog(props: BulkDialogProps) {
  return props.users.length === 1 ? <LiftOne {...props} user={props.users[0]} /> : <LiftType {...props} />;
}

function useReason() {
  const [reason, setReason] = useState('');
  const [invalid, setInvalid] = useState(false);
  const field = <ReasonField label="Motif de la levée" value={reason} invalid={invalid} onChange={(v) => { setReason(v); setInvalid(false); }} />;
  /** The trimmed reason, or undefined after flagging the field. */
  const check = () => (reasonOk(reason) ? reason.trim() : void setInvalid(true));
  return { field, check };
}

function LiftType(props: BulkDialogProps) {
  const id = useId();
  const [type, setType] = useState<SanctionLevel>(() => SANCTION_LEVELS.find((t) => props.users.some((u) => u.sanctionTypes.includes(t))) ?? 'warning');
  const { field, check } = useReason();
  const n = props.users.filter((u) => u.sanctionTypes.includes(type)).length;
  const submit = () => {
    const reason = check();
    return reason ? bulkUsers({ ids: props.users.map((u) => u.id), action: 'lift', liftType: type, reason }) : undefined;
  };
  return (
    <BulkDialog {...props} title="Lever les sanctions" submitLabel="Lever" intent="success" disabled={n === 0} onSubmit={submit}>
      <label htmlFor={id} style={fieldLabel}>
        Type de sanction à lever
      </label>
      <OnBrandSelect id={id} value={type} onChange={(e) => setType(e.target.value as SanctionLevel)} style={{ minHeight: 44, width: '100%', marginBottom: 8 }}>
        {SANCTION_LEVELS.map((t) => (
          <option key={t} value={t}>
            {SANCTION_LEVEL_LABEL[t]}
          </option>
        ))}
      </OnBrandSelect>
      <p style={{ ...note, fontWeight: 700 }}>{holders(n, type)}</p>
      {type === 'ban' && <Warning />}
      {field}
    </BulkDialog>
  );
}

function LiftOne({ user, ...props }: BulkDialogProps & { user: AdminUserRow }) {
  const id = useId();
  // ponytail: the first page of the history (20, newest first) holds the active ones unless 20+ later sanctions ended; « Historique des sanctions » pages further.
  const { state, data, retry } = useFetchState(() => getUserSanctions(user.id), [user.id]);
  const active = data?.items.filter((s) => s.active) ?? [];
  const [pick, setPick] = useState('');
  const chosen = active.find((s) => s.id === pick) ?? active[0];
  const { field, check } = useReason();
  const submit = () => {
    const reason = chosen && check();
    return reason ? liftSanction(chosen.id, reason).then(() => ({ done: 1, failed: [] })) : undefined;
  };

  let body;
  if (state === 'error')
    body = (
      <p role="alert" style={{ ...note, color: 'var(--red-text)' }}>
        Impossible de charger les sanctions.{' '}
        <button type="button" className="ep-btn-compact ep-btn-compact--secondary" onClick={retry}>
          Réessayer
        </button>
      </p>
    );
  else if (!data) body = <p role="status" style={note}>Chargement des sanctions</p>;
  else if (!chosen) body = <p style={note}>Aucune sanction active pour ce compte.</p>;
  else
    body = (
      <>
        <label htmlFor={id} style={fieldLabel}>
          Sanction à lever
        </label>
        <OnBrandSelect id={id} value={chosen.id} onChange={(e) => setPick(e.target.value)} style={{ minHeight: 44, width: '100%', marginBottom: 8 }}>
          {active.map((s) => (
            <option key={s.id} value={s.id}>
              {`${levelWithDuration(s.level, s.startsAt, s.endsAt)}, ${fmtDay(s.startsAt)}`}
            </option>
          ))}
        </OnBrandSelect>
        <p style={{ ...note, overflowWrap: 'anywhere' }}>Motif : {chosen.reason}</p>
        {chosen.level === 'ban' && <Warning />}
        {field}
      </>
    );

  return (
    <BulkDialog {...props} users={[user]} title="Lever la sanction" submitLabel="Lever" intent="success" disabled={!chosen} onSubmit={submit}>
      {body}
    </BulkDialog>
  );
}
