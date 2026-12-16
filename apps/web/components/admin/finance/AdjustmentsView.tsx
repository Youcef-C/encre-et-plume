'use client';

// AD-12 « Finances » › « Ajustements »: every manual correction of a creator's balance, newest first (append-only: a
// correction is a new entry). A new one starts from the person: the search leads to their financial summary, where
// « Ajuster le solde » asks for the signed amount and the motif.
import { useRouter } from 'next/navigation';
import type { BalanceAdjustmentDto } from '@encre-et-plume/shared';
import { MenuItem } from '../../OverflowMenu';
import { PersonSearch } from '../ActionLogAdmin';
import AdminTable, { type AdminColumn, type AdminFilter } from '../table/AdminTable';
import { PersonLink, euros, fmtTime } from './shared';
import { Section } from './TransactionsView';

export const signed = (cents: number) => (cents > 0 ? `+${euros(cents)}` : euros(cents));

const FILTERS: AdminFilter[] = [{ key: 'created', label: 'Date', kind: 'daterange' }];

const COLUMNS: AdminColumn<BalanceAdjustmentDto>[] = [
  { key: 'createdAt', label: 'Date', sortable: true, render: (a) => fmtTime(a.createdAt) },
  { key: 'creator', label: 'Personne', sortable: true, render: (a) => <PersonLink id={a.creator.id} name={a.creator.displayName} deleted={a.creator.deleted} /> },
  { key: 'amount', label: 'Montant', sortable: true, render: (a) => signed(a.amountCents) },
  { key: 'reason', label: 'Motif', maxWidth: 420, render: (a) => a.reason },
  { key: 'admin', label: 'Par', render: (a) => a.admin ?? 'Compte supprimé' },
];

export default function AdjustmentsView() {
  const router = useRouter();
  return (
    <div>
      <details style={{ marginBottom: 6 }}>
        <summary style={{ cursor: 'pointer', fontWeight: 700, minHeight: 44, display: 'flex', alignItems: 'center' }}>Nouvel ajustement</summary>
        <p style={{ fontSize: 13, color: 'var(--muted)', margin: '4px 0 10px' }}>
          L&apos;outil des écarts de rapprochement : choisissez la personne, puis « Ajuster le solde » sur sa fiche financière.
        </p>
        <PersonSearch id="adjust-person" hrefOf={(p) => `/admin/finances/utilisateurs/${p.id}`} />
      </details>

      <Section title="Ajustements enregistrés">
        <AdminTable<BalanceAdjustmentDto>
          path="/admin/finance/adjustments"
          title="Ajustements de solde"
          countLabel={(n) => (n === 1 ? '1 ajustement' : `${n} ajustements`)}
          columns={COLUMNS}
          filters={FILTERS}
          searchPlaceholder="Rechercher une personne ou un motif"
          rowActions={(a, close) =>
            a.creator.deleted ? (
              <p style={{ margin: 0, padding: '8px 13px', fontSize: 13, color: 'var(--muted)' }}>Compte supprimé : pas de fiche</p>
            ) : (
              <MenuItem ariaLabel={`Voir la fiche financière de ${a.creator.displayName}`} onClick={() => { close(); router.push(`/admin/finances/utilisateurs/${a.creator.id}`); }}>
                Voir la fiche financière
              </MenuItem>
            )
          }
          empty="Aucun ajustement."
          canExport
        />
      </Section>
    </div>
  );
}
