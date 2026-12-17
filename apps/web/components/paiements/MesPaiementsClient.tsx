'use client';

// MR-7 « Mes paiements » (route /mes-paiements, linked from the account menu and « Paramètres »): the payer's own
// payments, newest first, with a receipt per paid payment and a refund request where the server says it is allowed
// (14 days, one open request; the server enforces it, the page only mirrors `refundable`). Neither the redesign nor the
// prototype draws this screen: it takes the MR-6 « Versements » history table (flat --surface card, 2px ink rule under
// the head, text status pills, stacked into labelled cards under 640px) and the MR-4 dialog shell.
// Live wiring: GET /me/payments, GET /me/payments/:id/receipt, POST /me/payments/:id/refund-request.
import { useState } from 'react';
import Link from 'next/link';
import {
  PAYMENT_STATUS_LABEL,
  REFUND_DETAILS_MAX,
  REFUND_REASONS,
  REFUND_REASON_LABEL,
  paymentLabel,
  type PaymentDto,
  type PaymentStatus,
  type RefundReason,
} from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useSession } from '../../lib/session';
import { useFetchState, useOverride } from '../../lib/useFetchState';
import { formatCentsAmount } from '../../lib/work';
import { formatPublishedDate as longDate } from '../../lib/illustration';
import { DialogShell, errText, footerBtn, sectionLabel } from '../appels/modalShell';
import OnBrandSelect from '../form/OnBrandSelect';
import Parts from '../Parts';
import '../revenus/revenus.css';
import { useReadOnly } from '../../lib/viewAs';

const amount = (cents: number) => `${formatCentsAmount(cents)} €`;
const rowBtn: React.CSSProperties = { minHeight: 44, whiteSpace: 'nowrap' };
const note: React.CSSProperties = { margin: 0, fontSize: 12, lineHeight: 1.55, color: 'var(--muted)' };

/** The text is the status; the fill only repeats it (MR-6 pills). */
const STATUS_CLASS: Record<PaymentStatus, string> = {
  paid: 'ep-pay-status ep-pay-status--paid',
  refund_requested: 'ep-pay-status',
  partially_refunded: 'ep-pay-status ep-pay-status--refunded',
  refunded: 'ep-pay-status ep-pay-status--refunded',
  failed: 'ep-pay-status ep-pay-status--failed',
};

/** A payment's date is the day it was paid (a failed attempt: the day it was tried). */
const dateOf = (p: PaymentDto) => longDate(p.paidAt ?? p.createdAt);
/** « du paiement du 13 décembre 2026, 15 € »: what names each row's buttons for a screen reader. */
const which = (p: PaymentDto) => `du paiement du ${dateOf(p)}, ${amount(p.amountCents)}`;

export default function MesPaiementsClient() {
  const { account, loading: sessionLoading } = useSession();
  const feed = useFetchState(() => (account ? api.getMyPayments() : Promise.resolve(null)), [account?.id]);
  const [data, setData] = useOverride(feed.data);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const [asking, setAsking] = useState<PaymentDto | null>(null);
  const [sent, setSent] = useState(false);

  if (sessionLoading) return <div aria-busy="true" style={{ minHeight: 300 }} />;

  if (!account) {
    return (
      <main style={{ maxWidth: 640, margin: '60px auto', padding: '0 20px', textAlign: 'center' }}>
        <h1 className="ep-page-title" style={{ marginBottom: 10 }}>
          Mes paiements
        </h1>
        <p style={{ color: 'var(--muted)', fontSize: 15, marginBottom: 20 }}>Connectez-vous pour retrouver vos paiements et vos reçus.</p>
        <Link href="/connexion?redirect=/mes-paiements" className="ep-btn-primary" style={{ display: 'inline-block', fontSize: 13, padding: '10px 20px', textDecoration: 'none' }}>
          Se connecter
        </Link>
      </main>
    );
  }

  const items = data?.items ?? [];
  const cursor = data?.nextCursor ?? null;

  async function loadMore() {
    if (!cursor) return;
    setLoadingMore(true);
    setMoreError(false);
    try {
      const next = await api.getMyPayments(cursor);
      setData((prev) => prev && { items: [...prev.items, ...next.items], nextCursor: next.nextCursor });
    } catch {
      setMoreError(true);
    }
    setLoadingMore(false);
  }

  return (
    <main className="ep-rev">
      <header style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        <div className="ep-eyebrow">Compte › Mes paiements</div>
        <h1 className="ep-page-title">Mes paiements</h1>
        <p style={{ margin: 0, fontSize: 14, color: 'var(--muted)' }}>Vos reçus et vos demandes de remboursement.</p>
      </header>

      {sent && (
        <p role="status" style={{ background: 'var(--surface)', borderRadius: 4, padding: '13px 17px', margin: 0, fontSize: 13, fontWeight: 700 }}>
          Demande envoyée : nous vous préviendrons de la décision.
        </p>
      )}

      {feed.state === 'error' ? (
        <div role="alert" style={{ background: 'var(--surface)', borderRadius: 4, padding: '28px 16px', textAlign: 'center' }}>
          <p style={{ color: 'var(--red-text)', fontSize: 13, fontWeight: 700, margin: '0 0 12px' }}>Impossible de charger vos paiements.</p>
          <button type="button" onClick={feed.retry} className="ep-btn-primary" style={rowBtn}>
            Réessayer
          </button>
        </div>
      ) : !data ? (
        <div role="status" aria-label="Chargement des paiements…" className="ep-rev-card">
          {[0, 1, 2].map((i) => (
            <div key={i} aria-hidden="true" className="ep-skeleton-delayed" style={{ height: 52, borderBottom: '1px solid var(--line)', background: 'var(--chip)', opacity: 0.5 }} />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="ep-rev-card">
          <p className="ep-rev-empty">Aucun paiement pour l&apos;instant.</p>
        </div>
      ) : (
        <section aria-labelledby="ep-pays-title" className="ep-rev-card">
          <h2 id="ep-pays-title" className="ep-rev-sr">
            Paiements
          </h2>
          <table className="ep-rev-table" aria-labelledby="ep-pays-title" role="table">
            <thead role="rowgroup">
              <tr role="row">
                <th role="columnheader" scope="col">Date</th>
                <th role="columnheader" scope="col">Description</th>
                <th role="columnheader" scope="col">Montant</th>
                <th role="columnheader" scope="col">Statut</th>
                <th role="columnheader" scope="col">
                  <span className="ep-rev-sr">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {items.map((p) => (
                <PaymentRow key={p.id} p={p} onAsk={() => setAsking(p)} />
              ))}
            </tbody>
          </table>
          {cursor && (
            <div style={{ padding: '12px 18px', borderTop: '1px solid var(--line)', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <button type="button" onClick={() => void loadMore()} disabled={loadingMore} className="ep-btn-secondary" style={{ ...rowBtn, fontSize: 12, padding: '9px 16px' }}>
                Voir plus
              </button>
              {moreError && (
                <span role="alert" style={{ ...errText, margin: 0 }}>
                  Impossible de charger la suite.
                </span>
              )}
            </div>
          )}
        </section>
      )}

      {asking && (
        <RefundDialog
          payment={asking}
          onClose={() => setAsking(null)}
          onDone={(updated) => {
            setData((prev) => prev && { ...prev, items: prev.items.map((x) => (x.id === updated.id ? updated : x)) });
            setAsking(null);
            setSent(true);
          }}
        />
      )}
    </main>
  );
}

function PaymentRow({ p, onAsk }: { p: PaymentDto; onAsk: () => void }) {
  const [generating, setGenerating] = useState(false);
  const { lock } = useReadOnly(); // Task 25: a receipt is a private document, never downloaded in « Voir en tant que »
  const [error, setError] = useState(false);
  const request = p.refundRequest;

  async function download(get: () => Promise<void>) {
    setGenerating(true);
    setError(false);
    try {
      await get();
    } catch {
      setError(true);
    }
    setGenerating(false);
  }

  return (
    <tr role="row" className="ep-row-hover">
      <td role="cell" data-label="Date" style={{ whiteSpace: 'nowrap' }}>
        {dateOf(p)}
      </td>
      <td role="cell" data-label="Description" className="ep-rev-td-name">
        <Parts items={[paymentLabel(p), p.recipient]} />
      </td>
      <td role="cell" data-label="Montant" className="ep-rev-td-mine" style={{ whiteSpace: 'nowrap' }}>
        {amount(p.amountCents)}
      </td>
      <td role="cell" data-label="Statut">
        <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
          <span className={STATUS_CLASS[p.status]}>
            {p.status === 'partially_refunded' ? `${PAYMENT_STATUS_LABEL[p.status]} (${amount(p.refundedCents)})` : PAYMENT_STATUS_LABEL[p.status]}
          </span>
          {request?.status === 'approved' && <span style={note}>Demande acceptée</span>}
          {request?.status === 'denied' && <span style={note}>{request.decisionNote ? `Demande refusée : ${request.decisionNote}` : 'Demande refusée'}</span>}
        </span>
      </td>
      <td role="cell" data-label="">
        <span style={{ display: 'inline-flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 }}>
          {p.receiptNumber && (
            <button
              type="button"
              onClick={() => void download(() => api.downloadReceipt(p.id, p.receiptNumber!))}
              disabled={generating}
              {...lock}
              aria-label={`Reçu (PDF) ${which(p)}`}
              className="ep-btn-compact ep-btn-compact--secondary"
              style={rowBtn}
            >
              Reçu (PDF)
            </button>
          )}
          {/* A refund never edits the receipt: each one settled has its own credit note. */}
          {p.creditNotes.map((c) => (
            <button
              key={c.refundId}
              type="button"
              onClick={() => void download(() => api.downloadCreditNote(p.id, c.refundId, c.number))}
              disabled={generating}
              {...lock}
              aria-label={`Avoir (PDF) ${c.number} du ${longDate(c.issuedAt)}, ${amount(c.amountCents)}${c.status === 'cancelled' ? ', annulé' : ''}`}
              className="ep-btn-compact ep-btn-compact--secondary"
              style={rowBtn}
            >
              {/* An undone refund's credit note stays as issued, its status said (never withdrawn). */}
              {c.status === 'cancelled' ? 'Avoir annulé (PDF)' : 'Avoir (PDF)'}
            </button>
          ))}
          {p.refundable && (
            <button type="button" onClick={onAsk} aria-label={`Demander un remboursement ${which(p)}`} className="ep-btn-compact ep-btn-compact--secondary" style={rowBtn}>
              Demander un remboursement
            </button>
          )}
        </span>
        {generating && (
          <span role="status" style={{ ...note, display: 'block', marginTop: 4 }}>
            Génération du document…
          </span>
        )}
        {error && (
          <span role="alert" style={{ ...errText, display: 'block', margin: '4px 0 0' }}>
            Le document n&apos;a pas pu être généré. Réessayez.
          </span>
        )}
      </td>
    </tr>
  );
}

function RefundDialog({ payment, onClose, onDone }: { payment: PaymentDto; onClose: () => void; onDone: (p: PaymentDto) => void }) {
  const [reason, setReason] = useState<RefundReason | ''>('');
  const [details, setDetails] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!reason) return;
    setPending(true);
    setError(null);
    try {
      onDone(await api.requestRefund(payment.id, { reason, ...(details.trim() && { details: details.trim() }) }));
    } catch (e) {
      setError(apiErrorMessage(e, "La demande n'a pas pu être envoyée. Réessayez."));
      setPending(false);
    }
  }

  return (
    <DialogShell
      id="ep-refund-title"
      title="Demander un remboursement"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className="ep-btn-secondary" style={{ ...footerBtn, minHeight: 44 }}>
            Annuler
          </button>
          <button type="button" onClick={() => void submit()} disabled={!reason || pending} className="ep-btn-primary" style={{ ...footerBtn, minHeight: 44 }}>
            Envoyer la demande
          </button>
        </>
      }
    >
      <p style={{ margin: 0, fontSize: 13 }}>
        <Parts items={[paymentLabel(payment), payment.recipient]} /> {`${amount(payment.amountCents)}, le ${dateOf(payment)}.`}
      </p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span id="ep-refund-reason" style={sectionLabel}>
          Motif
        </span>
        <OnBrandSelect aria-label="Motif" value={reason} onChange={(e) => setReason(e.target.value as RefundReason)}>
          <option value="" disabled>
            Choisir un motif
          </option>
          {REFUND_REASONS.map((r) => (
            <option key={r} value={r}>
              {REFUND_REASON_LABEL[r]}
            </option>
          ))}
        </OnBrandSelect>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <label htmlFor="ep-refund-details" style={sectionLabel}>
          Détails
        </label>
        <textarea
          id="ep-refund-details"
          className="ep-input"
          rows={4}
          maxLength={REFUND_DETAILS_MAX}
          value={details}
          onChange={(e) => setDetails(e.target.value)}
          style={{ resize: 'vertical', fontFamily: 'inherit', fontSize: 13 }}
        />
      </div>
      <p style={note}>L&apos;équipe étudie chaque demande ; le montant remboursé revient sur votre moyen de paiement.</p>
      {error && (
        <p role="alert" style={errText}>
          {error}
        </p>
      )}
    </DialogShell>
  );
}
