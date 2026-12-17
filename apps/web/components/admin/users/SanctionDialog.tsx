'use client';

// AD-6: « Avertir », « Suspendre », « Bannir » for one person or a selection: one shared reason, applied per
// person by the API (notice, e-mail and action-log entry each); admins and oneself are skipped and reported.
import { useId, useState } from 'react';
import { SUSPENSION_DURATIONS } from '@encre-et-plume/shared';
import { bulkUsers } from '../../../lib/api';
import OnBrandSelect from '../../form/OnBrandSelect';
import { CONSEQUENCE } from '../../moderation/BanDialog';
import BulkDialog, { ReasonField, fieldLabel, note, reasonOk, type BulkDialogProps } from './BulkDialog';

export type SanctionAction = 'warn' | 'suspend' | 'ban';
const LABEL: Record<SanctionAction, string> = { warn: 'Avertir', suspend: 'Suspendre', ban: 'Bannir' };
const LEVEL = { warn: 'warning', suspend: 'suspension', ban: 'ban' } as const;
const days = (h: number) => `${h / 24} jour${h > 24 ? 's' : ''}`;

export default function SanctionDialog({ action, ...props }: BulkDialogProps & { action: SanctionAction }) {
  const durationId = useId();
  const [hours, setHours] = useState<number>(SUSPENSION_DURATIONS[1]);
  const [reason, setReason] = useState('');
  const [invalid, setInvalid] = useState(false);

  const submit = () => {
    if (!reasonOk(reason)) return void setInvalid(true);
    return bulkUsers({ ids: props.users.map((u) => u.id), action, reason: reason.trim(), ...(action === 'suspend' ? { durationHours: hours } : {}) });
  };

  return (
    <BulkDialog {...props} title={LABEL[action]} submitLabel={LABEL[action]} intent={action === 'warn' ? 'dark' : 'danger'} onSubmit={submit}>
      <p style={note}>{CONSEQUENCE[LEVEL[action]]}</p>
      {action === 'suspend' && (
        <div style={{ marginBottom: 12 }}>
          <label htmlFor={durationId} style={fieldLabel}>
            Durée de la suspension
          </label>
          <OnBrandSelect id={durationId} value={String(hours)} onChange={(e) => setHours(Number(e.target.value))} style={{ minHeight: 44, width: '100%' }}>
            {SUSPENSION_DURATIONS.map((h) => (
              <option key={h} value={String(h)}>
                {days(h)}
              </option>
            ))}
          </OnBrandSelect>
        </div>
      )}
      <ReasonField label="Motif de la sanction" value={reason} invalid={invalid} onChange={(v) => { setReason(v); setInvalid(false); }} />
    </BulkDialog>
  );
}
