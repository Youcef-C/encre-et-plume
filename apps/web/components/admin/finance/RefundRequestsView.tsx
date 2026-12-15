'use client';

// AD-12 « Finances » › « Remboursements »: the MR-7 requests. Pending ones oldest first, each with « Approuver » (the
// whole remainder, or a part; an optional note) and « Refuser » (a motif, sent to the requester); decided ones show
// who decided and why.
import { useState } from 'react';
import Link from 'next/link';
import { REFUND_REASON_LABEL, paymentLabel, type AdminRefundRequest, type RefundRequestStatus } from '@encre-et-plume/shared';
import { approveRefundRequest, denyRefundRequest, getFinanceRefundRequests } from '../../../lib/api';
import { useFetchState } from '../../../lib/useFetchState';
import { useSession } from '../../../lib/session';
import OnBrandSelect from '../../form/OnBrandSelect';
import Parts from '../../Parts';
import Toast from '../../Toast';
import { FinanceActionDialog, ListState, Pager, Pill, euros, financeChanged, fmtDay } from './shared';
import { useToast } from './TransactionsView';

const FILTERS: { value: RefundRequestStatus; label: string; empty: string }[] = [
  { value: 'pending', label: 'En attente', empty: 'Aucune demande en attente.' },
  { value: 'approved', label: 'Approuvées', empty: 'Aucune demande approuvée.' },
  { value: 'denied', label: 'Refusées', empty: 'Aucune demande refusée.' },
];

export default function RefundRequestsView() {
  const [status, setStatus] = useState<RefundRequestStatus>('pending');
  const [page, setPage] = useState(1);
  const [acting, setActing] = useState<{ request: AdminRefundRequest; approve: boolean } | null>(null);
  const { toast, say } = useToast();
  const me = useSession().account?.id;
  const { state, data, retry } = useFetchState(() => getFinanceRefundRequests({ status, page }), [status, page]);
  const filter = FILTERS.find((f) => f.value === status)!;

  const done = (message: string) => {
    setActing(null);
    financeChanged();
    say(message);
    retry();
  };

  return (
    <div>
      <OnBrandSelect
        aria-label="Filtrer les demandes"
        value={status}
        onChange={(e) => {
          setStatus(e.target.value as RefundRequestStatus);
          setPage(1);
        }}
        style={{ minHeight: 44, maxWidth: 240, marginBottom: 14 }}
      >
        {FILTERS.map((f) => (
          <option key={f.value} value={f.value}>
            {f.label}
          </option>
        ))}
      </OnBrandSelect>

      {state === 'error' ? (
        <ListState state="error" label="les demandes de remboursement" empty="" retry={retry} />
      ) : state === 'loading' || !data ? (
        <ListState state="loading" label="les demandes de remboursement" empty="" retry={retry} />
      ) : data.items.length === 0 ? (
        <ListState state="empty" label="les demandes de remboursement" empty={filter.empty} retry={retry} />
      ) : (
        <div className="ep-card" style={{ overflow: 'hidden' }}>
          <table className="ep-rev-table" role="table" aria-label="Demandes de remboursement">
            <thead role="rowgroup">
              <tr role="row">
                <th role="columnheader" scope="col">Demandée le</th>
                <th role="columnheader" scope="col">Personne</th>
                <th role="columnheader" scope="col">Paiement</th>
                <th role="columnheader" scope="col">Motif</th>
                <th role="columnheader" scope="col">Décision</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {data.items.map((r) => (
                <tr key={r.id} role="row">
                  <td role="cell" data-label="Demandée le" style={{ whiteSpace: 'nowrap' }}>
                    {fmtDay(r.createdAt)}
                  </td>
                  <td role="cell" data-label="Personne" className="ep-rev-td-name">
                    <Link href={`/admin/finances/utilisateurs/${r.requester.id}`}>{r.requester.displayName}</Link>
                  </td>
                  <td role="cell" data-label="Paiement">
                    <Parts items={[paymentLabel({ kind: r.payment.kind, tierName: null }), euros(r.payment.amountCents), r.payment.paidAt ? fmtDay(r.payment.paidAt) : null]} />
                    <div style={{ fontSize: 12 }}>{r.payment.description}</div>
                  </td>
                  <td role="cell" data-label="Motif" style={{ overflowWrap: 'anywhere' }}>
                    <b style={{ color: 'var(--ink)' }}>{REFUND_REASON_LABEL[r.reason]}</b>
                    {r.details && <div style={{ fontSize: 12 }}>{r.details}</div>}
                  </td>
                  <td role="cell" data-label="Décision">
                    {r.status === 'pending' && r.requester.id === me ? (
                      <span style={{ fontSize: 12 }}>Votre demande : une autre personne de l&apos;administration la traite.</span>
                    ) : r.status === 'pending' ? (
                      <div style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        <button type="button" className="ep-btn-success" aria-label={`Approuver la demande de ${r.requester.displayName}`} onClick={() => setActing({ request: r, approve: true })} disabled={r.payment.refundableCents === 0} style={{ minHeight: 44, padding: '0 14px' }}>
                          Approuver
                        </button>
                        <button type="button" className="ep-btn-danger-outline" aria-label={`Refuser la demande de ${r.requester.displayName}`} onClick={() => setActing({ request: r, approve: false })} style={{ minHeight: 44, padding: '0 14px' }}>
                          Refuser
                        </button>
                      </div>
                    ) : (
                      <div style={{ textAlign: 'right', overflowWrap: 'anywhere' }}>
                        <Pill strong={r.status === 'approved'}>{r.status === 'approved' ? 'Approuvée' : 'Refusée'}</Pill>
                        <div style={{ fontSize: 12 }}>
                          <Parts items={[r.decidedAt ? fmtDay(r.decidedAt) : null, r.decidedBy ? `par ${r.decidedBy}` : null]} />
                        </div>
                        {r.decisionNote && <div style={{ fontSize: 12 }}>{r.decisionNote}</div>}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}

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
