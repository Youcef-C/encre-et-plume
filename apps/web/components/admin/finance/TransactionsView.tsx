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
  type FinanceTxStatus,
  type FinanceTxType,
  type ReconciliationReport,
} from '@encre-et-plume/shared';
import { downloadAdminReceipt, getFinancePayment, getFinancePayout, getFinanceTransactions, refundPaymentAsAdmin } from '../../../lib/api';
import { apiErrorMessage } from '../../../lib/apiError';
import { useFetchState } from '../../../lib/useFetchState';
import { useSession } from '../../../lib/session';
import { useModalDialog } from '../../../lib/useModalDialog';
import OnBrandSelect from '../../form/OnBrandSelect';
import Parts from '../../Parts';
import Toast from '../../Toast';
import { WarningIcon } from '../../icons';
import { PersonSearch } from '../ActionLogAdmin';
import { FinanceActionDialog, ListState, Pager, PersonLink, Pill, Timeline, TxStatus, euros, financeChanged, fmtDay, fmtTime } from './shared';

const TOAST_MS = 4000;
const party = (p: FinanceTransaction['from']) => p?.name ?? 'Encre & Plume';
const refundable = (t: FinanceTransaction) => t.paymentId === t.id && (t.status === 'succeeded' || t.status === 'partially_refunded');
/** One's own money (paid or received as an account) is another admin's to act on: the server refuses it too. */
export const isMine = (t: FinanceTransaction, me: string | undefined) => !!me && (t.from?.id === me || (t.to?.kind === 'account' && t.to.id === me));
/** The list opens on the last 90 days (the server's default window too). */
const windowStart = () => new Date(Date.now() - FINANCE_DEFAULT_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);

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

export default function TransactionsView() {
  const userId = useSearchParams().get('userId') ?? undefined;
  const [type, setType] = useState<FinanceTxType | ''>('');
  const [status, setStatus] = useState<FinanceTxStatus | ''>('');
  const [from, setFrom] = useState(windowStart);
  const me = useSession().account?.id;
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<FinanceTransaction | null>(null);
  const [refunding, setRefunding] = useState<FinanceTransaction | null>(null);
  const { toast, say } = useToast();

  const { state, data, retry } = useFetchState(
    () =>
      getFinanceTransactions({
        type: type || undefined,
        status: status || undefined,
        userId,
        from: from ? new Date(`${from}T00:00:00`).toISOString() : undefined,
        to: to ? new Date(`${to}T23:59:59.999`).toISOString() : undefined,
        page,
      }),
    [type, status, from, to, userId, page],
  );
  const reset = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(1);
  };

  return (
    <div>
      {data?.reconciliation && <Reconciliation report={data.reconciliation} />}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
        <OnBrandSelect aria-label="Filtrer par type" value={type} onChange={(e) => reset(setType)(e.target.value as FinanceTxType | '')} style={{ flex: '1 1 160px', minHeight: 44 }}>
          <option value="">Tous les types</option>
          {FINANCE_TX_TYPES.map((t) => (
            <option key={t} value={t}>
              {FINANCE_TX_TYPE_LABEL[t]}
            </option>
          ))}
        </OnBrandSelect>
        <OnBrandSelect aria-label="Filtrer par statut" value={status} onChange={(e) => reset(setStatus)(e.target.value as FinanceTxStatus | '')} style={{ flex: '1 1 160px', minHeight: 44 }}>
          <option value="">Tous les statuts</option>
          {FINANCE_TX_STATUSES.map((s) => (
            <option key={s} value={s}>
              {FINANCE_TX_STATUS_LABEL[s]}
            </option>
          ))}
        </OnBrandSelect>
        <label style={{ flex: '1 1 150px', fontSize: 12, fontWeight: 700 }}>
          Du
          <input type="date" className="ep-input" value={from} max={to || undefined} onChange={(e) => reset(setFrom)(e.target.value)} aria-describedby="fin-window-hint" style={{ display: 'block', width: '100%', minHeight: 44, marginTop: 2 }} />
        </label>
        <label style={{ flex: '1 1 150px', fontSize: 12, fontWeight: 700 }}>
          Au
          <input type="date" className="ep-input" value={to} min={from || undefined} onChange={(e) => reset(setTo)(e.target.value)} style={{ display: 'block', width: '100%', minHeight: 44, marginTop: 2 }} />
        </label>
      </div>

      <p id="fin-window-hint" style={{ margin: '-6px 0 12px', fontSize: 12, color: 'var(--muted)' }}>
        Sans date de début : les {FINANCE_DEFAULT_WINDOW_DAYS} derniers jours.
      </p>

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

      {state === 'error' ? (
        <ListState state="error" label="les transactions" empty="" retry={retry} />
      ) : state === 'loading' || !data ? (
        <ListState state="loading" label="les transactions" empty="" retry={retry} />
      ) : data.items.length === 0 ? (
        <ListState state="empty" label="les transactions" empty="Aucune transaction." retry={retry} />
      ) : (
        <div className="ep-card" style={{ overflow: 'hidden' }}>
          <table className="ep-rev-table" role="table" aria-label="Transactions">
            <thead role="rowgroup">
              <tr role="row">
                <th role="columnheader" scope="col">Date</th>
                <th role="columnheader" scope="col">Type</th>
                <th role="columnheader" scope="col">De / À</th>
                <th role="columnheader" scope="col">Montant</th>
                <th role="columnheader" scope="col">Statut</th>
                <th role="columnheader" scope="col">
                  <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Actions</span>
                </th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {data.items.map((t) => (
                <tr key={`${t.type}-${t.id}`} role="row">
                  <td role="cell" data-label="Date" style={{ whiteSpace: 'nowrap' }}>
                    {fmtDay(t.at)}
                  </td>
                  <td role="cell" data-label="Type">
                    {FINANCE_TX_TYPE_LABEL[t.type]}
                  </td>
                  <td role="cell" data-label="De / À" className="ep-rev-td-name">
                    <Parts items={[party(t.from), `→ ${party(t.to)}`]} />
                    {t.to?.payoutsFrozen && (
                      <>
                        {' '}
                        <Pill>Versements gelés</Pill>
                      </>
                    )}
                  </td>
                  <td role="cell" data-label="Montant" className="ep-rev-td-mine" style={{ whiteSpace: 'nowrap' }}>
                    {euros(t.amountCents)}
                  </td>
                  <td role="cell" data-label="Statut">
                    <TxStatus status={t.status} />
                  </td>
                  <td role="cell" data-label="">
                    <div style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                      <button type="button" className="ep-btn-secondary" aria-label={`Détails : ${FINANCE_TX_TYPE_LABEL[t.type]} du ${fmtDay(t.at)}, ${euros(t.amountCents)}`} onClick={() => setOpen(t)} style={{ minHeight: 44, padding: '0 14px' }}>
                        Détails
                      </button>
                      {refundable(t) && !isMine(t, me) && (
                        <button type="button" className="ep-btn-danger-outline" aria-label={`Rembourser : ${FINANCE_TX_TYPE_LABEL[t.type]} du ${fmtDay(t.at)}, ${euros(t.amountCents)}`} onClick={() => setRefunding(t)} style={{ minHeight: 44, padding: '0 14px' }}>
                          Rembourser
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}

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
