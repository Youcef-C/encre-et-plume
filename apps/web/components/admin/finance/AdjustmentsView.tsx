'use client';

// AD-12 « Finances » › « Ajustements »: every manual correction of a creator's balance, newest first (append-only: a
// correction is a new entry). A new one starts from the person: the search leads to their financial summary, where
// « Ajuster le solde » asks for the signed amount and the motif.
import { useState } from 'react';
import Link from 'next/link';
import { getBalanceAdjustments } from '../../../lib/api';
import { useFetchState } from '../../../lib/useFetchState';
import { PersonSearch } from '../ActionLogAdmin';
import { ListState, Pager, euros, fmtTime } from './shared';
import { Section } from './TransactionsView';

export const signed = (cents: number) => (cents > 0 ? `+${euros(cents)}` : euros(cents));

export default function AdjustmentsView() {
  const [page, setPage] = useState(1);
  const { state, data, retry } = useFetchState(() => getBalanceAdjustments({ page }), [page]);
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
        {state === 'error' ? (
          <ListState state="error" label="les ajustements" empty="" retry={retry} />
        ) : state === 'loading' || !data ? (
          <ListState state="loading" label="les ajustements" empty="" retry={retry} />
        ) : data.items.length === 0 ? (
          <ListState state="empty" label="les ajustements" empty="Aucun ajustement." retry={retry} />
        ) : (
          <div className="ep-card" style={{ overflow: 'hidden' }}>
            <table className="ep-rev-table" role="table" aria-label="Ajustements de solde">
              <thead role="rowgroup">
                <tr role="row">
                  <th role="columnheader" scope="col">Date</th>
                  <th role="columnheader" scope="col">Personne</th>
                  <th role="columnheader" scope="col">Montant</th>
                  <th role="columnheader" scope="col">Motif</th>
                  <th role="columnheader" scope="col">Par</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {data.items.map((a) => (
                  <tr key={a.id} role="row">
                    <td role="cell" data-label="Date" style={{ whiteSpace: 'nowrap' }}>
                      {fmtTime(a.createdAt)}
                    </td>
                    <td role="cell" data-label="Personne" className="ep-rev-td-name">
                      <Link href={`/admin/finances/utilisateurs/${a.creator.id}`}>{a.creator.displayName}</Link>
                    </td>
                    <td role="cell" data-label="Montant" className="ep-rev-td-mine" style={{ whiteSpace: 'nowrap' }}>
                      {signed(a.amountCents)}
                    </td>
                    <td role="cell" data-label="Motif" style={{ overflowWrap: 'anywhere' }}>
                      {a.reason}
                    </td>
                    <td role="cell" data-label="Par">
                      {a.admin ?? 'Compte supprimé'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
      </Section>
    </div>
  );
}
