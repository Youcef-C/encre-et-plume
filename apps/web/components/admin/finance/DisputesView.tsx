'use client';

// AD-12 « Finances » › « Litiges »: the chargebacks the provider's events opened, still to fight by default. Each row:
// its status as text, the charge and its payer, the evidence deadline, what the ledger held from the creators (on a
// lost dispute: the clawback executed on their balance), its history; the staff adds notes and marks the evidence
// sent. Won and lost are the provider's word only (they move money).
import { useRef, useState } from 'react';
import { DISPUTE_STATUSES, DISPUTE_STATUS_LABEL, type DisputeStatus, type FinanceDispute } from '@encre-et-plume/shared';
import { updateFinanceDispute } from '../../../lib/api';
import { useModalDialog } from '../../../lib/useModalDialog';
import { MenuItem } from '../../OverflowMenu';
import AdminTable, { type AdminColumn, type AdminFilter } from '../table/AdminTable';
import Parts from '../../Parts';
import Toast from '../../Toast';
import { FinanceActionDialog, PersonLink, Pill, Timeline, euros, financeChanged, fmtDay } from './shared';
import { useToast } from './TransactionsView';

const OPEN = new Set<DisputeStatus>(['received', 'evidence_required']);

function money(d: FinanceDispute): string {
  if (d.status === 'lost') return `Repris sur le solde : ${euros(d.heldCents)}`;
  if (d.status === 'won') return `Restitué : ${euros(d.heldCents)}`;
  return `Retenu : ${euros(d.heldCents)}`;
}

const FILTERS: AdminFilter[] = [
  { key: 'status', label: 'Statut', kind: 'multi', options: DISPUTE_STATUSES.map((s) => ({ value: s, label: DISPUTE_STATUS_LABEL[s] })) },
  { key: 'created', label: 'Ouvert le', kind: 'daterange' },
];

const COLUMNS: AdminColumn<FinanceDispute>[] = [
  { key: 'createdAt', label: 'Ouvert le', sortable: true, render: (d) => fmtDay(d.createdAt) },
  {
    key: 'payment',
    label: 'Paiement',
    maxWidth: 420,
    render: (d) => (
      <>
        <PersonLink id={d.payment.payer.id} name={d.payment.payer.displayName} deleted={d.payment.payer.deleted} />{' '}
        <Parts items={[d.payment.description, euros(d.payment.amountCents), d.pspDisputeId]} />
      </>
    ),
  },
  { key: 'amount', label: 'Montant', sortable: true, render: (d) => <Parts items={[<b key="a" style={{ color: 'var(--ink)' }}>{euros(d.amountCents)}</b>, money(d)]} /> },
  {
    key: 'status',
    label: 'Statut',
    sortable: true,
    maxWidth: 360,
    render: (d) => (
      <>
        <Pill strong={d.status === 'evidence_required' || d.status === 'lost'}>{DISPUTE_STATUS_LABEL[d.status]}</Pill>{' '}
        <Parts items={[d.reason, d.evidenceSubmittedAt ? `Preuves envoyées le ${fmtDay(d.evidenceSubmittedAt)}` : null]} />
      </>
    ),
  },
  { key: 'dueBy', label: 'Échéance', sortable: true, render: (d) => (d.resolvedAt ? `Clos le ${fmtDay(d.resolvedAt)}` : d.dueBy ? fmtDay(d.dueBy) : 'Non précisée') },
];

export default function DisputesView() {
  const [acting, setActing] = useState<{ dispute: FinanceDispute; evidence: boolean } | null>(null);
  const [history, setHistory] = useState<FinanceDispute | null>(null);
  const [refresh, setRefresh] = useState(0);
  const { toast, say } = useToast();

  return (
    <div>
      <p style={{ margin: '0 0 8px', fontSize: 12, color: 'var(--muted)' }}>Sans filtre de statut : les litiges en cours.</p>
      <AdminTable<FinanceDispute>
        path="/admin/finance/disputes"
        title="Litiges"
        countLabel={(n) => (n === 1 ? '1 litige' : `${n} litiges`)}
        columns={COLUMNS}
        filters={FILTERS}
        searchPlaceholder="Rechercher une personne ou un litige"
        refreshKey={refresh}
        rowActions={(d, close) => (
          <>
            {d.status === 'evidence_required' && !d.evidenceSubmittedAt && (
              <MenuItem ariaLabel={`Preuves envoyées, litige ${d.pspDisputeId}`} onClick={() => { close(); setActing({ dispute: d, evidence: true }); }}>
                Preuves envoyées
              </MenuItem>
            )}
            {OPEN.has(d.status) && (
              <MenuItem ariaLabel={`Ajouter une note, litige ${d.pspDisputeId}`} onClick={() => { close(); setActing({ dispute: d, evidence: false }); }}>
                Ajouter une note
              </MenuItem>
            )}
            <MenuItem ariaLabel={`Historique du litige ${d.pspDisputeId}`} onClick={() => { close(); setHistory(d); }}>
              Historique
            </MenuItem>
          </>
        )}
        empty="Aucun litige dans cette liste."
        canExport
      />
      {history && <HistoryDialog dispute={history} onClose={() => setHistory(null)} />}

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
            setRefresh((n) => n + 1);
          }}
          onClose={() => setActing(null)}
        />
      )}
      <Toast message={toast} />
    </div>
  );
}

/** The dispute's timeline in a small dialog (rows are one line each, so the history opens from the row menu). */
function HistoryDialog({ dispute, onClose }: { dispute: FinanceDispute; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useModalDialog(ref, onClose, false);
  return (
    <>
      <div aria-hidden="true" onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(22, 19, 15, 0.65)', zIndex: 60 }} />
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="dispute-history-title" style={{ position: 'fixed', zIndex: 61, top: '50%', left: '50%', transform: 'translate(-50%, -50%)', width: 'min(520px, calc(100vw - 24px))', maxHeight: '85vh', overflowY: 'auto', background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 4, padding: 18 }}>
        <h3 id="dispute-history-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 16, letterSpacing: '.06em', textTransform: 'uppercase', margin: '0 0 10px' }}>
          Historique du litige {dispute.pspDisputeId}
        </h3>
        <Timeline entries={dispute.timeline} label={`Historique du litige ${dispute.pspDisputeId}`} />
        <button type="button" className="ep-btn-secondary" onClick={onClose} style={{ minHeight: 44, padding: '0 16px', marginTop: 14 }}>
          Fermer
        </button>
      </div>
    </>
  );
}
