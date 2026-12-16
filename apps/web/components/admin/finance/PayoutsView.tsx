'use client';

// AD-12 « Finances » › « Versements »: platform payout oversight. The creators whose payouts are frozen (motif, who,
// « Réactiver »), then every payout across creators (« À venir », « Versés », « Échec »), each with « Geler les
// versements » for its creator or the « Versements gelés » badge. A freeze stops withdrawals and the monthly run; the
// earnings keep accruing (the creator's « Versements » page says it and sends them to the support).
import { useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { FINANCE_TX_STATUS_LABEL, type FinanceTransaction, type FinanceTxStatus, type PayoutFreezeDto } from '@encre-et-plume/shared';
import { freezePayouts, getPayoutProjection, unfreezePayouts } from '../../../lib/api';
import { useFetchState } from '../../../lib/useFetchState';
import { useSession } from '../../../lib/session';
import { MenuItem } from '../../OverflowMenu';
import AdminTable, { type AdminColumn, type AdminFilter } from '../table/AdminTable';
import Parts from '../../Parts';
import Toast from '../../Toast';
import { FinanceActionDialog, PersonLink, Pill, TxStatus, euros, financeChanged, fmtDay } from './shared';
import { TransactionDrawer, useToast } from './TransactionsView';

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

const PAYOUT_STATUSES: FinanceTxStatus[] = ['pending', 'held', 'succeeded', 'failed'];
const PAYOUT_FILTERS: AdminFilter[] = [
  { key: 'status', label: 'Statut', kind: 'multi', options: PAYOUT_STATUSES.map((v) => ({ value: v, label: FINANCE_TX_STATUS_LABEL[v] })) },
  { key: 'at', label: 'Période', kind: 'daterange' },
];
const FREEZE_COLUMNS: AdminColumn<PayoutFreezeDto>[] = [
  { key: 'frozenAt', label: 'Gelé le', sortable: true, render: (f) => fmtDay(f.frozenAt) },
  { key: 'creator', label: 'Personne', sortable: true, render: (f) => <PersonLink id={f.creator.id} name={f.creator.displayName} deleted={f.creator.deleted} style={{ fontWeight: 700 }} /> },
  { key: 'reason', label: 'Motif', maxWidth: 420, render: (f) => f.reason },
  { key: 'frozenBy', label: 'Par', render: (f) => f.frozenBy ?? 'Compte supprimé' },
];

/** « Versements » (every payout, newest first) and « Versements gelés »: one table at a time, chosen by `?vue=geles`. */
export default function PayoutsView() {
  const frozenView = useSearchParams().get('vue') === 'geles';
  const [acting, setActing] = useState<{ creator: Creator; unfreeze: boolean } | null>(null);
  const [open, setOpen] = useState<FinanceTransaction | null>(null);
  const [refresh, setRefresh] = useState(0);
  const { toast, say } = useToast();
  const me = useSession().account?.id;
  const projection = useFetchState(getPayoutProjection, []);
  const reload = () => {
    setRefresh((n) => n + 1);
    projection.retry();
  };
  const p = projection.data;

  const columns: AdminColumn<FinanceTransaction>[] = [
    { key: 'date', label: 'Demandé le', sortable: true, render: (t) => fmtDay(t.at) },
    {
      key: 'person',
      label: 'Personne',
      render: (t) => (
        <>
          <PersonLink id={t.to!.id} name={t.to!.name} deleted={t.to!.deleted} />
          {t.to?.payoutsFrozen && (
            <>
              {' '}
              <Pill>Versements gelés</Pill>
            </>
          )}
        </>
      ),
    },
    { key: 'amount', label: 'Net versé', sortable: true, render: (t) => euros(t.amountCents) },
    { key: 'status', label: 'Statut', sortable: true, render: (t) => <TxStatus status={t.status} /> },
  ];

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

      <nav aria-label="Vues des versements" className="ep-rev-tabs" style={{ margin: '14px 0' }}>
        <Link href="/admin/finances/versements" aria-current={frozenView ? undefined : 'page'} className="ep-rev-tab">
          Versements
        </Link>
        <Link href="/admin/finances/versements?vue=geles" aria-current={frozenView ? 'page' : undefined} className="ep-rev-tab">
          Versements gelés
        </Link>
      </nav>

      {frozenView ? (
        <AdminTable<PayoutFreezeDto>
          key="frozen"
          path="/admin/finance/payout-freezes"
          title="Versements gelés"
          countLabel={(n) => (n === 1 ? '1 personne' : `${n} personnes`)}
          columns={FREEZE_COLUMNS}
          searchPlaceholder="Rechercher une personne ou un motif"
          ignoreKeys={['vue']}
          refreshKey={refresh}
          rowActions={(f, close) =>
            f.id === me ? (
              <p style={{ margin: 0, padding: '8px 13px', fontSize: 13, color: 'var(--muted)' }}>Votre argent : une autre personne de l&apos;administration décide.</p>
            ) : (
              <MenuItem ariaLabel={`Réactiver les versements de ${f.creator.displayName}`} onClick={() => { close(); setActing({ creator: { id: f.creator.id, name: f.creator.displayName }, unfreeze: true }); }}>
                Réactiver les versements
              </MenuItem>
            )
          }
          empty="Aucun versement gelé."
          canExport
        />
      ) : (
        <AdminTable<FinanceTransaction>
          key="payouts"
          path="/admin/finance/transactions"
          title="Versements aux artistes"
          countLabel={(n) => (n === 1 ? '1 versement' : `${n} versements`)}
          columns={columns}
          filters={PAYOUT_FILTERS}
          searchPlaceholder="Rechercher une personne"
          fixed={{ type: 'payout' }}
          ignoreKeys={['vue']}
          refreshKey={refresh}
          rowActions={(t, close) => {
            const creator = { id: t.to!.id, name: t.to!.name, deleted: t.to!.deleted };
            return (
              <>
                <MenuItem ariaLabel={`Détails du versement à ${creator.name} du ${fmtDay(t.at)}`} onClick={() => { close(); setOpen(t); }}>
                  Détails
                </MenuItem>
                {creator.id !== me && !creator.deleted && (
                  <MenuItem
                    accent={!t.to?.payoutsFrozen}
                    ariaLabel={`${t.to?.payoutsFrozen ? 'Réactiver' : 'Geler'} les versements de ${creator.name}`}
                    onClick={() => { close(); setActing({ creator, unfreeze: !!t.to?.payoutsFrozen }); }}
                  >
                    {t.to?.payoutsFrozen ? 'Réactiver les versements' : 'Geler les versements'}
                  </MenuItem>
                )}
              </>
            );
          }}
          empty="Aucun versement."
          canExport
        />
      )}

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
