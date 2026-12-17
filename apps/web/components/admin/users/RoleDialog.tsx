'use client';

// AD-6: bulk « Changer le rôle ». Never to admin: granting admin stays the one-person, confirmed row action.
import { useId, useState } from 'react';
import { BULK_USER_ROLES } from '@encre-et-plume/shared';
import { bulkUsers } from '../../../lib/api';
import { ROLE_LABELS } from '../../../lib/role';
import OnBrandSelect from '../../form/OnBrandSelect';
import BulkDialog, { fieldLabel, note, type BulkDialogProps } from './BulkDialog';

type BulkRole = (typeof BULK_USER_ROLES)[number];

export default function RoleDialog(props: BulkDialogProps) {
  const id = useId();
  const [role, setRole] = useState<BulkRole>('utilisateur');
  return (
    <BulkDialog {...props} title="Changer le rôle" submitLabel="Confirmer" intent="primary" onSubmit={() => bulkUsers({ ids: props.users.map((u) => u.id), action: 'role', role })}>
      <label htmlFor={id} style={fieldLabel}>
        Nouveau rôle
      </label>
      <OnBrandSelect id={id} value={role} onChange={(e) => setRole(e.target.value as BulkRole)} style={{ minHeight: 44, width: '100%', marginBottom: 12 }}>
        {BULK_USER_ROLES.map((r) => (
          <option key={r} value={r}>
            {ROLE_LABELS[r]}
          </option>
        ))}
      </OnBrandSelect>
      <p style={{ ...note, margin: 0 }}>Le changement s&apos;applique dès la prochaine requête de chaque personne. Les comptes admin de la sélection ne changent pas.</p>
    </BulkDialog>
  );
}
