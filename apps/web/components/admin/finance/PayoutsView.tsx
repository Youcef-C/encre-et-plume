'use client';

// AD-12 « Finances » › « Versements »: platform payout oversight. The creators whose payouts are frozen (motif, who,
// « Réactiver »), then every payout across creators (« À venir », « Versés », « Échec »), each with « Geler les
// versements » for its creator or the « Versements gelés » badge. A freeze stops withdrawals and the monthly run; the
// earnings keep accruing (the creator's « Versements » page says it and sends them to the support).
import { useState } from 'react';
import Link from 'next/link';
import type { FinanceTransaction, FinanceTxStatus } from '@encre-et-plume/shared';
import { freezePayouts, getFinanceTransactions, getPayoutFreezes, getPayoutProjection, unfreezePayouts } from '../../../lib/api';
import { useFetchState } from '../../../lib/useFetchState';
import { useSession } from '../../../lib/session';
import OnBrandSelect from '../../form/OnBrandSelect';
import Parts from '../../Parts';
import Toast from '../../Toast';
import { FinanceActionDialog, ListState, Pager, Pill, TxStatus, euros, financeChanged, fmtDay } from './shared';
import { Section, TransactionDrawer, useToast } from './TransactionsView';

const PAYOUT_FILTERS: { value: FinanceTxStatus | ''; label: string }[] = [
  { value: '', label: 'Tous les versements' },
  { value: 'pending', label: 'À venir' },
  { value: 'succeeded', label: 'Versés' },
  { value: 'failed', label: 'Échec' },
];

export interface Creator {
  id: string;
  name: string;
}

/** « Geler les versements » / « Réactiver », with the motif; shared with the per-person summary. */
export function FreezeDialog({ creator, unfreeze, onClose, onDone }: { creator: Creator; unfreeze: boolean; onClose: () => void; onDone: (message: string) => void }) {
  return (
    <FinanceActionDialog
      title={unfreeze ? 'Réactiver les versements' : 'Geler les versements'}
      lines={
        unfreeze
          ? [<>Les versements de <b key="n">{creator.name}</b> reprennent : retrait et versement automatique à nouveau possibles.</>]
          : [<>Les versements de <b key="n">{creator.name}</b> seront suspendus : ni retrait ni versement automatique.</>, "Ses gains continuent de s'accumuler. La personne est prévenue sans le motif, qui reste interne."]
      }
      confirmLabel={unfreeze ? 'Réactiver' : 'Geler les versements'}
      intent={unfreeze ? 'success' : 'danger'}
      onConfirm={async (i) => {
        const res = await (unfreeze ? unfreezePayouts : freezePayouts)(creator.id, { reason: i.reason, idempotencyKey: i.idempotencyKey });
        financeChanged();
        // A payout in flight is parked, never transferred while frozen; the reconciliation says if the provider had it already.
        const held = res.heldPayouts?.length ? ` Versement en cours suspendu : ${res.heldPayouts.map((p) => euros(p.netCents)).join(', ')}.` : '';
        onDone(unfreeze ? `Versements de ${creator.name} réactivés.` : `Versements de ${creator.name} gelés.${held}`);
      }}
      onClose={onClose}
    />
  );
}

export default function PayoutsView() {
  const [status, setStatus] = useState<FinanceTxStatus | ''>('');
  const [page, setPage] = useState(1);
  const [freezePage, setFreezePage] = useState(1);
  const [acting, setActing] = useState<{ creator: Creator; unfreeze: boolean } | null>(null);
  const [open, setOpen] = useState<FinanceTransaction | null>(null);
  const { toast, say } = useToast();
  const me = useSession().account?.id;
  const projection = useFetchState(getPayoutProjection, []);
  const freezes = useFetchState(() => getPayoutFreezes(freezePage), [freezePage]);
  const payouts = useFetchState(() => getFinanceTransactions({ type: 'payout', status: status || undefined, page }), [status, page]);
  const reload = () => {
    freezes.retry();
    payouts.retry();
    projection.retry();
  };
  const p = projection.data;

  return (
    <div>
      {p && (
        <section role="region" aria-label="Prochain versement automatique" className="ep-card" style={{ padding: '12px 16px', marginBottom: 4 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.03em' }}>Prochain versement automatique, le {fmtDay(p.runDate)}</div>
          <p style={{ margin: '4px 0 0' }}>
            <Parts
              peers
              items={[
                <>
                  <b>{p.payouts}</b> versement{p.payouts > 1 ? 's' : ''}
                </>,
                <>
                  <b>{euros(p.netCents)}</b> nets
                </>,
                p.adjustmentCents ? <>dont <b>{euros(p.adjustmentCents)}</b> d&apos;ajustements</> : null,
              ]}
            />
          </p>
          <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--muted)' }}>
            <Parts items={[`${p.frozen} gelé${p.frozen > 1 ? 's' : ''}`, `${p.inFlight} déjà en cours`, `${p.belowMinimum} sous le minimum`]} />
          </p>
        </section>
      )}
      <Section title="Versements gelés">
        {freezes.state === 'error' ? (
          <ListState state="error" label="les versements gelés" empty="" retry={freezes.retry} />
        ) : !freezes.data ? (
          <ListState state="loading" label="les versements gelés" empty="" retry={freezes.retry} />
        ) : freezes.data.items.length === 0 ? (
          <ListState state="empty" label="les versements gelés" empty="Aucun versement gelé." retry={freezes.retry} />
        ) : (
          <ul className="ep-card" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {freezes.data.items.map((f) => (
              <li key={f.creator.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '10px 14px', borderBottom: '1px solid var(--line)' }}>
                <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  <Link href={`/admin/finances/utilisateurs/${f.creator.id}`} style={{ fontWeight: 700 }}>
                    {f.creator.displayName}
                  </Link>{' '}
                  <Pill>Versements gelés</Pill>
                  <div style={{ fontSize: 13, color: 'var(--muted)' }}>
                    <Parts items={[f.reason, `le ${fmtDay(f.frozenAt)}`, f.frozenBy ? `par ${f.frozenBy}` : null]} />
                  </div>
                </div>
                <button type="button" className="ep-btn-success" aria-label={`Réactiver les versements de ${f.creator.displayName}`} onClick={() => setActing({ creator: { id: f.creator.id, name: f.creator.displayName }, unfreeze: true })} style={{ minHeight: 44, padding: '0 14px' }}>
                  Réactiver
                </button>
              </li>
            ))}
          </ul>
        )}
        {freezes.data && <Pager page={freezes.data.page} pageSize={freezes.data.pageSize} total={freezes.data.total} onPage={setFreezePage} />}
      </Section>

      <Section title="Versements">
        <OnBrandSelect
          aria-label="Filtrer les versements"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as FinanceTxStatus | '');
            setPage(1);
          }}
          style={{ minHeight: 44, maxWidth: 240, margin: '4px 0 14px' }}
        >
          {PAYOUT_FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </OnBrandSelect>
        {payouts.state === 'error' ? (
          <ListState state="error" label="les versements" empty="" retry={payouts.retry} />
        ) : !payouts.data ? (
          <ListState state="loading" label="les versements" empty="" retry={payouts.retry} />
        ) : payouts.data.items.length === 0 ? (
          <ListState state="empty" label="les versements" empty="Aucun versement." retry={payouts.retry} />
        ) : (
          <div className="ep-card" style={{ overflow: 'hidden' }}>
            <table className="ep-rev-table" role="table" aria-label="Versements aux artistes">
              <thead role="rowgroup">
                <tr role="row">
                  <th role="columnheader" scope="col">Demandé le</th>
                  <th role="columnheader" scope="col">Personne</th>
                  <th role="columnheader" scope="col">Net versé</th>
                  <th role="columnheader" scope="col">Statut</th>
                  <th role="columnheader" scope="col">
                    <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {payouts.data.items.map((t) => {
                  const creator = { id: t.to!.id, name: t.to!.name };
                  return (
                    <tr key={t.id} role="row">
                      <td role="cell" data-label="Demandé le" style={{ whiteSpace: 'nowrap' }}>
                        {fmtDay(t.at)}
                      </td>
                      <td role="cell" data-label="Personne" className="ep-rev-td-name">
                        <Link href={`/admin/finances/utilisateurs/${creator.id}`}>{creator.name}</Link>
                      </td>
                      <td role="cell" data-label="Net versé" className="ep-rev-td-mine" style={{ whiteSpace: 'nowrap' }}>
                        {euros(t.amountCents)}
                      </td>
                      <td role="cell" data-label="Statut">
                        <TxStatus status={t.status} />
                      </td>
                      <td role="cell" data-label="">
                        <div style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center' }}>
                          <button type="button" className="ep-btn-secondary" aria-label={`Détails du versement à ${creator.name} du ${fmtDay(t.at)}`} onClick={() => setOpen(t)} style={{ minHeight: 44, padding: '0 14px' }}>
                            Détails
                          </button>
                          {t.to?.payoutsFrozen ? (
                            <Pill>Versements gelés</Pill>
                          ) : creator.id === me ? null : (
                            <button type="button" className="ep-btn-danger-outline" aria-label={`Geler les versements de ${creator.name}`} onClick={() => setActing({ creator, unfreeze: false })} style={{ minHeight: 44, padding: '0 14px' }}>
                              Geler les versements
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {payouts.data && <Pager page={payouts.data.page} pageSize={payouts.data.pageSize} total={payouts.data.total} onPage={setPage} />}
      </Section>

      {open && <TransactionDrawer row={open} onClose={() => setOpen(null)} onChanged={reload} say={say} />}
      {acting && (
        <FreezeDialog
          creator={acting.creator}
          unfreeze={acting.unfreeze}
          onClose={() => setActing(null)}
          onDone={(m) => {
            setActing(null);
            say(m);
            reload();
          }}
        />
      )}
      <Toast message={toast} />
    </div>
  );
}
