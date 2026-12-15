'use client';

// AD-12 « Finances » › « Litiges »: the chargebacks the provider's events opened, still to fight by default. Each row:
// its status as text, the charge and its payer, the evidence deadline, what the ledger held from the creators (on a
// lost dispute: the clawback executed on their balance), its history; the staff adds notes and marks the evidence
// sent. Won and lost are the provider's word only (they move money).
import { useState } from 'react';
import Link from 'next/link';
import { DISPUTE_STATUSES, DISPUTE_STATUS_LABEL, type DisputeStatus, type FinanceDispute } from '@encre-et-plume/shared';
import { getFinanceDisputes, updateFinanceDispute } from '../../../lib/api';
import { useFetchState } from '../../../lib/useFetchState';
import OnBrandSelect from '../../form/OnBrandSelect';
import Parts from '../../Parts';
import Toast from '../../Toast';
import { FinanceActionDialog, ListState, Pager, Pill, Timeline, euros, financeChanged, fmtDay } from './shared';
import { useToast } from './TransactionsView';

type Filter = DisputeStatus | 'open' | '';
const OPEN = new Set<DisputeStatus>(['received', 'evidence_required']);

function money(d: FinanceDispute): string {
  if (d.status === 'lost') return `Repris sur le solde : ${euros(d.heldCents)}`;
  if (d.status === 'won') return `Restitué : ${euros(d.heldCents)}`;
  return `Retenu : ${euros(d.heldCents)}`;
}

export default function DisputesView() {
  const [status, setStatus] = useState<Filter>('open');
  const [page, setPage] = useState(1);
  const [acting, setActing] = useState<{ dispute: FinanceDispute; evidence: boolean } | null>(null);
  const { toast, say } = useToast();
  const { state, data, retry } = useFetchState(() => getFinanceDisputes({ status: status || undefined, page }), [status, page]);

  return (
    <div>
      <OnBrandSelect
        aria-label="Filtrer les litiges"
        value={status}
        onChange={(e) => {
          setStatus(e.target.value as Filter);
          setPage(1);
        }}
        style={{ minHeight: 44, maxWidth: 240, marginBottom: 14 }}
      >
        <option value="open">En cours</option>
        <option value="">Tous les litiges</option>
        {DISPUTE_STATUSES.map((s) => (
          <option key={s} value={s}>
            {DISPUTE_STATUS_LABEL[s]}
          </option>
        ))}
      </OnBrandSelect>

      {state === 'error' ? (
        <ListState state="error" label="les litiges" empty="" retry={retry} />
      ) : state === 'loading' || !data ? (
        <ListState state="loading" label="les litiges" empty="" retry={retry} />
      ) : data.items.length === 0 ? (
        <ListState state="empty" label="les litiges" empty={status === 'open' ? 'Aucun litige en cours.' : 'Aucun litige.'} retry={retry} />
      ) : (
        <div className="ep-card" style={{ overflow: 'hidden' }}>
          <table className="ep-rev-table" role="table" aria-label="Litiges">
            <thead role="rowgroup">
              <tr role="row">
                <th role="columnheader" scope="col">Ouvert le</th>
                <th role="columnheader" scope="col">Paiement</th>
                <th role="columnheader" scope="col">Montant</th>
                <th role="columnheader" scope="col">Statut</th>
                <th role="columnheader" scope="col">Échéance</th>
                <th role="columnheader" scope="col">Suivi</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {data.items.map((d) => (
                <tr key={d.id} role="row">
                  <td role="cell" data-label="Ouvert le" style={{ whiteSpace: 'nowrap' }}>
                    {fmtDay(d.createdAt)}
                  </td>
                  <td role="cell" data-label="Paiement" className="ep-rev-td-name">
                    <Link href={`/admin/finances/utilisateurs/${d.payment.payer.id}`}>{d.payment.payer.displayName}</Link>
                    <div style={{ fontSize: 12, fontWeight: 400, color: 'var(--muted)' }}>
                      <Parts items={[d.payment.description, euros(d.payment.amountCents), d.pspDisputeId]} />
                    </div>
                  </td>
                  <td role="cell" data-label="Montant" style={{ whiteSpace: 'nowrap' }}>
                    <b style={{ color: 'var(--ink)' }}>{euros(d.amountCents)}</b>
                    <div style={{ fontSize: 12 }}>{money(d)}</div>
                  </td>
                  <td role="cell" data-label="Statut">
                    <Pill strong={d.status === 'evidence_required' || d.status === 'lost'}>{DISPUTE_STATUS_LABEL[d.status]}</Pill>
                    {d.reason && <div style={{ fontSize: 12 }}>{d.reason}</div>}
                    {d.evidenceSubmittedAt && <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink)' }}>Preuves envoyées le {fmtDay(d.evidenceSubmittedAt)}</div>}
                  </td>
                  <td role="cell" data-label="Échéance" style={{ whiteSpace: 'nowrap' }}>
                    {d.resolvedAt ? `Clos le ${fmtDay(d.resolvedAt)}` : d.dueBy ? fmtDay(d.dueBy) : 'Non précisée'}
                  </td>
                  <td role="cell" data-label="Suivi">
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
                      {OPEN.has(d.status) && (
                        <div style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                          {d.status === 'evidence_required' && !d.evidenceSubmittedAt && (
                            <button type="button" className="ep-btn-dark" onClick={() => setActing({ dispute: d, evidence: true })} style={{ minHeight: 44, padding: '0 14px' }}>
                              Preuves envoyées
                            </button>
                          )}
                          <button type="button" className="ep-btn-secondary" onClick={() => setActing({ dispute: d, evidence: false })} style={{ minHeight: 44, padding: '0 14px' }}>
                            Ajouter une note
                          </button>
                        </div>
                      )}
                      <details style={{ textAlign: 'left', width: '100%', maxWidth: 320 }}>
                        <summary style={{ cursor: 'pointer', minHeight: 44, display: 'flex', alignItems: 'center', justifyContent: 'flex-end' }}>Historique</summary>
                        <Timeline entries={d.timeline} label={`Historique du litige ${d.pspDisputeId}`} />
                      </details>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}

      {acting && (
        <FinanceActionDialog
          title={acting.evidence ? 'Preuves envoyées' : 'Ajouter une note'}
          lines={[
            <>
              Litige de {euros(acting.dispute.amountCents)} sur le paiement de <b>{acting.dispute.payment.payer.displayName}</b>.
            </>,
            acting.evidence ? "Les preuves sont notées comme envoyées depuis le tableau de bord du prestataire. Le statut reste celui que donne le prestataire." : "La note rejoint l'historique du litige.",
          ]}
          reasonLabel="Note"
          confirmLabel={acting.evidence ? 'Confirmer' : 'Enregistrer la note'}
          intent="primary"
          onConfirm={async (i) => {
            await updateFinanceDispute(acting.dispute.id, { note: i.reason, idempotencyKey: i.idempotencyKey, ...(acting.evidence && { evidenceSubmitted: true }) });
            setActing(null);
            financeChanged();
            say(acting.evidence ? 'Litige mis à jour : preuves envoyées.' : 'Note enregistrée.');
            retry();
          }}
          onClose={() => setActing(null)}
        />
      )}
      <Toast message={toast} />
    </div>
  );
}
