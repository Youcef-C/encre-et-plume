'use client';

// AD-12 « Finances » › « Remboursements »: the MR-7 requests. Pending ones oldest first, each with « Approuver » (the
// whole remainder, or a part; an optional note) and « Refuser » (a motif, sent to the requester); decided ones show
// who decided and why.
import { useState } from 'react';
import { REFUND_REASONS, REFUND_REASON_LABEL, paymentLabel, type AdminRefundRequest, type RefundRequestStatus } from '@encre-et-plume/shared';
import { approveRefundRequest, denyRefundRequest } from '../../../lib/api';
import { MenuItem } from '../../OverflowMenu';
import AdminTable, { type AdminColumn, type AdminFilter } from '../table/AdminTable';
import Parts from '../../Parts';
import Toast from '../../Toast';
import { FinanceActionDialog, PersonLink, Pill, euros, financeChanged, fmtDay } from './shared';
import { useToast } from './TransactionsView';

const STATUS_LABEL: Record<RefundRequestStatus, string> = { pending: 'En attente', approved: 'Approuvée', denied: 'Refusée' };
const FILTERS: AdminFilter[] = [
  { key: 'status', label: 'Statut', kind: 'multi', options: (['pending', 'approved', 'denied'] as const).map((v) => ({ value: v, label: STATUS_LABEL[v] })) },
  { key: 'reason', label: 'Motif', kind: 'multi', options: REFUND_REASONS.map((v) => ({ value: v, label: REFUND_REASON_LABEL[v] })) },
  { key: 'created', label: 'Demandée le', kind: 'daterange' },
];

const COLUMNS: AdminColumn<AdminRefundRequest>[] = [
  { key: 'createdAt', label: 'Demandée le', sortable: true, render: (r) => fmtDay(r.createdAt) },
  { key: 'requester', label: 'Personne', sortable: true, render: (r) => <PersonLink id={r.requester.id} name={r.requester.displayName} deleted={r.requester.deleted} /> },
  {
    key: 'amount',
    label: 'Paiement',
    sortable: true,
    maxWidth: 420,
    render: (r) => <Parts items={[paymentLabel({ kind: r.payment.kind, tierName: null }), euros(r.payment.amountCents), r.payment.paidAt ? fmtDay(r.payment.paidAt) : null, r.payment.description]} />,
  },
  { key: 'reason', label: 'Motif', maxWidth: 360, render: (r) => <Parts items={[REFUND_REASON_LABEL[r.reason], r.details]} /> },
  {
    key: 'status',
    label: 'Décision',
    sortable: true,
    maxWidth: 360,
    render: (r) =>
      r.status === 'pending' ? (
        <Pill>En attente</Pill>
      ) : (
        <>
          <Pill strong={r.status === 'approved'}>{STATUS_LABEL[r.status]}</Pill>{' '}
          <Parts items={[r.decidedAt ? fmtDay(r.decidedAt) : null, r.decidedBy ? `par ${r.decidedBy}` : null, r.decisionNote]} />
        </>
      ),
  },
];

export default function RefundRequestsView() {
  const [acting, setActing] = useState<{ request: AdminRefundRequest; approve: boolean } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const { toast, say } = useToast();

  const done = (message: string) => {
    setActing(null);
    financeChanged();
    say(message);
    setRefresh((n) => n + 1);
  };

  return (
    <div>
      <p style={{ margin: '0 0 8px', fontSize: 12, color: 'var(--muted)' }}>Sans filtre de statut : les demandes en attente.</p>
      <AdminTable<AdminRefundRequest>
        path="/admin/finance/refund-requests"
        title="Demandes de remboursement"
        countLabel={(n) => (n === 1 ? '1 demande' : `${n} demandes`)}
        columns={COLUMNS}
        filters={FILTERS}
        searchPlaceholder="Rechercher une personne ou un paiement"
        refreshKey={refresh}
        rowActions={(r, close) =>
          r.status !== 'pending' ? (
            <p style={{ margin: 0, padding: '8px 13px', fontSize: 13, color: 'var(--muted)' }}>Demande déjà traitée</p>
          ) : r.ownMoney ? (
            <p style={{ margin: 0, padding: '8px 13px', fontSize: 13, color: 'var(--muted)' }}>Votre argent : une autre personne de l&apos;administration décide.</p>
          ) : (
            <>
              {r.payment.refundableCents > 0 && (
                <MenuItem ariaLabel={`Approuver la demande de ${r.requester.displayName}`} onClick={() => { close(); setActing({ request: r, approve: true }); }}>
                  Approuver
                </MenuItem>
              )}
              <MenuItem accent ariaLabel={`Refuser la demande de ${r.requester.displayName}`} onClick={() => { close(); setActing({ request: r, approve: false }); }}>
                Refuser
              </MenuItem>
            </>
          )
        }
        empty="Aucune demande dans cette liste."
        canExport
      />

      {acting?.approve && (
        <FinanceActionDialog
          title="Approuver le remboursement"
          lines={[
            <>
              Rembourser <b>{acting.request.requester.displayName}</b> sur son paiement de {euros(acting.request.payment.amountCents)}.
            </>,
            `Reste remboursable : ${euros(acting.request.payment.refundableCents)}. Sans montant, tout le reste est remboursé.`,
          ]}
          amount={{ label: 'Montant à rembourser (vide : tout le reste)', max: acting.request.payment.refundableCents, hint: 'En euros, par exemple 10,00.' }}
          reasonLabel="Note pour la personne"
          reasonOptional
          confirmLabel="Approuver"
          intent="success"
          onConfirm={async (i) => {
            const res = await approveRefundRequest(acting.request.id, { amountCents: i.amountCents, note: i.reason || undefined, idempotencyKey: i.idempotencyKey });
            done(`Demande approuvée : ${euros(res.amountCents ?? 0)} en cours de remboursement.`);
          }}
          onClose={() => setActing(null)}
        />
      )}
      {acting && !acting.approve && (
        <FinanceActionDialog
          title="Refuser le remboursement"
          lines={[
            <>
              Refuser la demande de <b>{acting.request.requester.displayName}</b> sur son paiement de {euros(acting.request.payment.amountCents)}.
            </>,
            'Le motif est envoyé à la personne.',
          ]}
          confirmLabel="Refuser"
          intent="danger"
          onConfirm={async (i) => {
            await denyRefundRequest(acting.request.id, { note: i.reason, idempotencyKey: i.idempotencyKey });
            done('Demande refusée : la personne est prévenue.');
          }}
          onClose={() => setActing(null)}
        />
      )}
      <Toast message={toast} />
    </div>
  );
}
