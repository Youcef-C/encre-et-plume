'use client';

// AD-12 « Finances » › « Transactions »: payments, refunds and payouts in one filtered table (type, status, period,
// one person), the last reconciliation's discrepancies above it, and a drawer per row (PSP ids, receipt, refunds,
// disputes, timeline with the admins' names). « Rembourser » on a payment row or in its drawer: amount (capped at the
// un-refunded remainder server-side) and motif, through the one confirmation dialog.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  DISPUTE_STATUS_LABEL,
  FINANCE_DEFAULT_WINDOW_DAYS,
  FINANCE_SELF_ACTION_MESSAGE,
  FINANCE_TX_STATUSES,
  FINANCE_TX_STATUS_LABEL,
  FINANCE_TX_TYPES,
  FINANCE_TX_TYPE_LABEL,
  RECONCILIATION_DRIFT_LABEL,
  type FinancePaymentDetail,
  type FinancePayoutDetail,
  type FinanceTransaction,
  type FinanceTransactionsResponse,
  type ReconciliationReport,
} from '@encre-et-plume/shared';
import { downloadAdminReceipt, getFinancePayment, getFinancePayout, refundPaymentAsAdmin } from '../../../lib/api';
import { apiErrorMessage } from '../../../lib/apiError';
import { useFetchState } from '../../../lib/useFetchState';
import { useSession } from '../../../lib/session';
import { useModalDialog } from '../../../lib/useModalDialog';
import { MenuItem } from '../../OverflowMenu';
import AdminTable, { type AdminColumn, type AdminFilter } from '../table/AdminTable';
import Parts from '../../Parts';
import Toast from '../../Toast';
import { WarningIcon } from '../../icons';
import { PersonSearch } from '../ActionLogAdmin';
import { FinanceActionDialog, ListState, PersonLink, Pill, Timeline, TxStatus, euros, financeChanged, fmtDay, fmtTime } from './shared';

const TOAST_MS = 4000;
const party = (p: FinanceTransaction['from']) => p?.name ?? 'Encre & Plume';
const refundable = (t: FinanceTransaction) => t.paymentId === t.id && (t.status === 'succeeded' || t.status === 'partially_refunded');
/** One's own money (paid or received as an account) is another admin's to act on: the server refuses it too. */
export const isMine = (t: FinanceTransaction, me: string | undefined) => !!me && (t.from?.id === me || (t.to?.kind === 'account' && t.to.id === me));

export function useToast() {
  const [toast, setToast] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const say = (m: string) => {
    setToast(m);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), TOAST_MS);
  };
  return { toast, say };
}

const FILTERS: AdminFilter[] = [
  { key: 'type', label: 'Type', kind: 'multi', options: FINANCE_TX_TYPES.map((t) => ({ value: t, label: FINANCE_TX_TYPE_LABEL[t] })) },
  { key: 'status', label: 'Statut', kind: 'multi', options: FINANCE_TX_STATUSES.map((t) => ({ value: t, label: FINANCE_TX_STATUS_LABEL[t] })) },
  { key: 'at', label: 'Période', kind: 'daterange' },
];

const COLUMNS: AdminColumn<FinanceTransaction>[] = [
  { key: 'date', label: 'Date', sortable: true, render: (t) => fmtDay(t.at) },
  { key: 'type', label: 'Type', sortable: true, render: (t) => FINANCE_TX_TYPE_LABEL[t.type] },
  {
    key: 'party',
    label: 'De / À',
    render: (t) => (
      <>
        <Parts items={[party(t.from), `→ ${party(t.to)}`]} />
        {t.to?.payoutsFrozen && (
          <>
            {' '}
            <Pill>Versements gelés</Pill>
          </>
        )}
      </>
    ),
  },
  { key: 'amount', label: 'Montant', sortable: true, render: (t) => euros(t.amountCents) },
  { key: 'status', label: 'Statut', sortable: true, render: (t) => <TxStatus status={t.status} /> },
];

export default function TransactionsView() {
  const userId = useSearchParams().get('userId') ?? undefined;
  const me = useSession().account?.id;
  const [open, setOpen] = useState<FinanceTransaction | null>(null);
  const [refunding, setRefunding] = useState<FinanceTransaction | null>(null);
  const [reconciliation, setReconciliation] = useState<ReconciliationReport | null>(null);
  const [refresh, setRefresh] = useState(0);
  const { toast, say } = useToast();
  const retry = () => setRefresh((n) => n + 1);
  const label = (t: FinanceTransaction) => `${FINANCE_TX_TYPE_LABEL[t.type]} du ${fmtDay(t.at)}, ${euros(t.amountCents)}`;

  return (
    <div>
      {reconciliation && <Reconciliation report={reconciliation} />}

      {userId ? (
        <p className="ep-card" style={{ padding: '10px 14px', display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', margin: '0 0 14px' }}>
          <b>Transactions d&apos;une seule personne</b>
          <Link href={`/admin/finances/utilisateurs/${userId}`} style={{ minHeight: 44, display: 'inline-flex', alignItems: 'center' }}>
            Voir sa fiche financière
          </Link>
          <Link href="/admin/finances" style={{ minHeight: 44, display: 'inline-flex', alignItems: 'center' }}>
            Retirer le filtre
          </Link>
        </p>
      ) : (
        <details style={{ marginBottom: 14 }}>
          <summary style={{ cursor: 'pointer', fontWeight: 700, minHeight: 44, display: 'flex', alignItems: 'center' }}>Filtrer sur une personne</summary>
          <div style={{ paddingTop: 8 }}>
            <PersonSearch id="finance-person" hrefOf={(p) => `/admin/finances?userId=${p.id}`} />
          </div>
        </details>
      )}

      <p style={{ margin: '0 0 8px', fontSize: 12, color: 'var(--muted)' }}>Sans date de début : les {FINANCE_DEFAULT_WINDOW_DAYS} derniers jours.</p>

      <AdminTable<FinanceTransaction>
        path="/admin/finance/transactions"
        title="Transactions"
        countLabel={(n) => (n === 1 ? '1 transaction' : `${n} transactions`)}
        columns={COLUMNS}
        filters={FILTERS}
        searchPlaceholder="Rechercher une personne"
        fixed={userId ? { userId } : undefined}
        ignoreKeys={['userId']}
        refreshKey={refresh}
        onLoaded={(r) => setReconciliation((r as FinanceTransactionsResponse).reconciliation)}
        rowActions={(t, close) => (
          <>
            <MenuItem ariaLabel={`Détails : ${label(t)}`} onClick={() => { close(); setOpen(t); }}>
              Détails
            </MenuItem>
            {refundable(t) && !isMine(t, me) && (
              <MenuItem accent ariaLabel={`Rembourser : ${label(t)}`} onClick={() => { close(); setRefunding(t); }}>
                Rembourser
              </MenuItem>
            )}
          </>
        )}
        empty="Aucune transaction."
        canExport
      />

      {open && <TransactionDrawer row={open} onClose={() => setOpen(null)} onChanged={retry} say={say} />}
      {refunding && (
        <RefundDialog
          paymentId={refunding.id}
          target={`${FINANCE_TX_TYPE_LABEL[refunding.type]} de ${party(refunding.from)} du ${fmtDay(refunding.at)}`}
          paidCents={refunding.amountCents}
          onClose={() => setRefunding(null)}
          onDone={(m) => {
            setRefunding(null);
            say(m);
            retry();
          }}
        />
      )}
      <Toast message={toast} />
    </div>
  );
}

function Reconciliation({ report }: { report: ReconciliationReport }) {
  const kinds = Object.entries(report.drift).filter(([, n]) => n > 0);
  if (!kinds.length) return null;
  return (
    <div role="region" aria-label="Écarts de rapprochement" className="ep-card" style={{ padding: '12px 16px', marginBottom: 16, borderLeft: '4px solid var(--red)' }}>
      <p style={{ margin: '0 0 6px', fontWeight: 700, display: 'flex', gap: 8, alignItems: 'center' }}>
        <WarningIcon size={18} />
        Écarts du rapprochement du {fmtTime(report.at)}
      </p>
      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
        {kinds.map(([k, n]) => (
          <li key={k} style={{ overflowWrap: 'anywhere' }}>
            <Parts items={[RECONCILIATION_DRIFT_LABEL[k] ?? k, <b key="n">{n}</b>, report.ids[k]?.length ? report.ids[k].join(', ') : null]} />
          </li>
        ))}
      </ul>
      <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--muted)' }}>Le registre n&apos;est jamais corrigé automatiquement : un ajustement manuel règle un écart confirmé.</p>
    </div>
  );
}

/** « Rembourser »: the amount (empty = the whole remainder) and the motif, sent to the payer. */
export function RefundDialog({ paymentId, target, paidCents, maxCents, onClose, onDone }: { paymentId: string; target: string; paidCents: number; maxCents?: number; onClose: () => void; onDone: (message: string) => void }) {
  return (
    <FinanceActionDialog
      title="Rembourser"
      lines={[
        <>
          <b>{target}</b>, payé {euros(paidCents)}.
        </>,
        maxCents !== undefined ? `Reste remboursable : ${euros(maxCents)}. Le motif est envoyé à la personne qui a payé.` : 'Le motif est envoyé à la personne qui a payé.',
      ]}
      amount={{ label: 'Montant à rembourser (vide : tout le reste)', max: maxCents, hint: 'En euros, par exemple 5,00.' }}
      confirmLabel="Rembourser"
      intent="danger"
      onConfirm={async (i) => {
        const res = await refundPaymentAsAdmin(paymentId, { amountCents: i.amountCents, reason: i.reason, idempotencyKey: i.idempotencyKey });
        financeChanged();
        onDone(`Remboursement de ${euros(res.amountCents ?? 0)} lancé.`);
      }}
      onClose={onClose}
    />
  );
}

export function TransactionDrawer({ row, onClose, onChanged, say }: { row: FinanceTransaction; onClose: () => void; onChanged: () => void; say: (m: string) => void }) {
  const isPayout = row.type === 'payout';
  const { state, data, retry } = useFetchState<FinancePaymentDetail | FinancePayoutDetail>(
    () => (isPayout ? getFinancePayout(row.id) : getFinancePayment(row.paymentId!)),
    [row.id],
  );
  const [refunding, setRefunding] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalDialog(dialogRef, onClose, refunding);
  const payment = !isPayout && data && 'refunds' in data ? data : null;
  const payout = isPayout && data && 'payout' in data ? data : null;

  return (
    <>
      <div aria-hidden="true" onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(22, 19, 15, 0.65)', zIndex: 60 }} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="fin-drawer-title"
        aria-busy={state === 'loading'}
        style={{ position: 'fixed', top: 0, right: 0, bottom: 0, zIndex: 61, width: 'min(520px, 100vw)', display: 'flex', flexDirection: 'column', background: 'var(--surface)', borderLeft: '1px solid var(--line)' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '14px 18px', borderBottom: '2px solid var(--ink)' }}>
          <h3 id="fin-drawer-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 16, letterSpacing: '.06em', textTransform: 'uppercase', margin: 0 }}>
            {FINANCE_TX_TYPE_LABEL[row.type]} du {fmtDay(row.at)}
          </h3>
          <button type="button" className="ep-btn-secondary" onClick={onClose} style={{ minHeight: 44, padding: '0 14px' }}>
            Fermer
          </button>
        </div>
        <div style={{ overflowY: 'auto', padding: '14px 18px 24px', fontSize: 14, lineHeight: 1.5 }}>
          {state === 'error' ? (
            <ListState state="error" label="ce détail" empty="" retry={retry} />
          ) : !data ? (
            <p role="status" style={{ color: 'var(--muted)' }}>Chargement du détail</p>
          ) : (
            <>
              <dl style={{ margin: '0 0 16px', display: 'grid', gridTemplateColumns: 'max-content minmax(0, 1fr)', gap: '6px 14px' }}>
                <Line term="Montant">{euros(data.transaction.amountCents)}</Line>
                <Line term="Statut">
                  <TxStatus status={data.transaction.status} />
                </Line>
                <Line term="De">{party(data.transaction.from)}</Line>
                <Line term="À">
                  {data.transaction.to?.kind === 'account' ? <PersonLink id={data.transaction.to.id} name={data.transaction.to.name} deleted={data.transaction.to.deleted} /> : party(data.transaction.to)}
                  {data.transaction.to?.payoutsFrozen && (
                    <>
                      {' '}
                      <Pill>Versements gelés</Pill>
                    </>
                  )}
                </Line>
                {payment && (
                  <>
                    <Line term="Objet">{payment.description}</Line>
                    <Line term="Remboursé">{euros(payment.refundedCents)}</Line>
                    <Line term="Reste remboursable">{euros(payment.refundableCents)}</Line>
                    <Line term="Référence du paiement">
                      <code>{payment.providerRef}</code>
                    </Line>
                    {payment.paymentIntentRef && (
                      <Line term="Paiement chez le prestataire">
                        <code>{payment.paymentIntentRef}</code>
                      </Line>
                    )}
                    <Line term="Reçu">
                      {payment.receiptNumber ? (
                        <button
                          type="button"
                          className="ep-btn-compact--dark"
                          onClick={() => {
                            setDownloadError(null);
                            downloadAdminReceipt(payment.transaction.id, payment.receiptNumber!).catch((e) => setDownloadError(apiErrorMessage(e, "Le reçu n'a pas pu être téléchargé.")));
                          }}
                          style={{ minHeight: 44 }}
                        >
                          Télécharger le reçu {payment.receiptNumber}
                        </button>
                      ) : (
                        'Aucun (paiement échoué)'
                      )}
                      {downloadError && (
                        <span role="alert" style={{ display: 'block', color: 'var(--red-text)', fontWeight: 700 }}>
                          {downloadError}
                        </span>
                      )}
                    </Line>
                  </>
                )}
                {payout && (
                  <>
                    <Line term="Période">{payout.payout.periodLabel}</Line>
                    <Line term="Brut">{euros(payout.payout.grossCents)}</Line>
                    <Line term="Commission et TVA">{euros(-(payout.payout.commissionCents + payout.payout.vatCents))}</Line>
                    {/* AD-12: paid as it is, outside the fees: gross − fees + adjustments = net. */}
                    {payout.payout.adjustmentCents !== 0 && <Line term="Ajustements">{`${payout.payout.adjustmentCents > 0 ? '+' : ''}${euros(payout.payout.adjustmentCents)}`}</Line>}
                    <Line term="Net versé">{euros(payout.payout.netCents)}</Line>
                    {payout.providerRef && (
                      <Line term="Référence du virement">
                        <code>{payout.providerRef}</code>
                      </Line>
                    )}
                    {payout.destinationRef && (
                      <Line term="Compte de versement">
                        <code>{payout.destinationRef}</code>
                      </Line>
                    )}
                    {payout.bankFailureCode && <Line term="Refus de la banque">{payout.bankFailureCode}</Line>}
                  </>
                )}
              </dl>

              {payment?.ownMoney && <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--muted)' }}>{FINANCE_SELF_ACTION_MESSAGE}</p>}
              {payment && (
                <>
                  {!payment.ownMoney && (
                  <button
                    type="button"
                    className="ep-btn-danger-outline"
                    disabled={payment.refundableCents === 0}
                    aria-describedby={payment.refundableCents === 0 ? 'fin-no-refund' : undefined}
                    onClick={() => setRefunding(true)}
                    style={{ minHeight: 44, padding: '0 16px', marginBottom: 6 }}
                  >
                    Rembourser
                  </button>
                  )}
                  {!payment.ownMoney && payment.refundableCents === 0 && (
                    <p id="fin-no-refund" style={{ margin: '0 0 14px', fontSize: 12, color: 'var(--muted)' }}>
                      Rien à rembourser : ce paiement est remboursé, en cours de remboursement ou échoué.
                    </p>
                  )}

                  <Section title="Remboursements">
                    {payment.refunds.length === 0 ? (
                      <p style={{ margin: 0, color: 'var(--muted)' }}>Aucun remboursement.</p>
                    ) : (
                      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                        {payment.refunds.map((r) => (
                          <li key={r.id} style={{ padding: '6px 0', borderBottom: '1px solid var(--line)', overflowWrap: 'anywhere' }}>
                            <Parts items={[euros(r.amountCents), fmtDay(r.createdAt), r.creditNoteNumber ? `avoir ${r.creditNoteNumber}` : null, r.providerRef]} />{' '}
                            <TxStatus status={r.status} />
                          </li>
                        ))}
                      </ul>
                    )}
                  </Section>
                  <Section title="Litiges">
                    {payment.disputes.length === 0 ? (
                      <p style={{ margin: 0, color: 'var(--muted)' }}>Aucun litige.</p>
                    ) : (
                      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                        {payment.disputes.map((d) => (
                          <li key={d.id} style={{ padding: '6px 0', borderBottom: '1px solid var(--line)', overflowWrap: 'anywhere' }}>
                            <Parts items={[euros(d.amountCents), d.pspDisputeId, d.dueBy ? `preuves avant le ${fmtDay(d.dueBy)}` : null]} /> <Pill strong={d.status === 'lost'}>{DISPUTE_STATUS_LABEL[d.status]}</Pill>
                          </li>
                        ))}
                      </ul>
                    )}
                  </Section>
                </>
              )}
              <Section title="Historique">
                <Timeline entries={data.timeline} />
              </Section>
            </>
          )}
        </div>
      </div>
      {refunding && payment && (
        <RefundDialog
          paymentId={payment.transaction.id}
          target={`${FINANCE_TX_TYPE_LABEL[row.type]} de ${party(payment.transaction.from)} du ${fmtDay(payment.transaction.at)}`}
          paidCents={payment.transaction.amountCents}
          maxCents={payment.refundableCents}
          onClose={() => setRefunding(false)}
          onDone={(m) => {
            setRefunding(false);
            say(m);
            retry();
            onChanged();
          }}
        />
      )}
    </>
  );
}

function Line({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <>
      <dt style={{ color: 'var(--muted)', fontSize: 12, fontWeight: 700 }}>{term}</dt>
      <dd style={{ margin: 0, overflowWrap: 'anywhere' }}>{children}</dd>
    </>
  );
}

export function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section style={{ marginTop: 16 }}>
      <h4 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 13, letterSpacing: '.06em', textTransform: 'uppercase', margin: '0 0 6px', paddingBottom: 4, borderBottom: '2px solid var(--ink)' }}>{title}</h4>
      {children}
    </section>
  );
}
