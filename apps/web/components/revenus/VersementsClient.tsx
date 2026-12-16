'use client';

// MR-6 « Revenus » › « Versements » (route /revenus/versements). The redesign draws no Revenus screen: this
// is the prototype's VERSEMENTS section in the redesign tokens (flat --surface cards, 1px --line, 4px radius,
// the 2px ink rule under the table head). The dark « Solde disponible » card (the amount, the next automatic
// payout, « Retirer maintenant » and « Calendrier »), the « Méthode de versement » card (the red halftone
// swatch, « Compte bancaire », the masked IBAN, « Modifier », the fee note), then the history table.
// Recorded deviations: the fee note names the VAT base (« + TVA sur la commission ») and drops « Reçus
// disponibles dans Documents » (receipts are MR-7) and its « · »; « Calendrier » opens the schedule (the
// prototype draws no target); a failed payout reads « Échec » (its money is back in the balance); with no
// method the card offers « Ajouter un IBAN »; the first row is this period's balance, « À venir ».
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  PAYOUTS_FROZEN_MESSAGE,
  PAYOUT_COMMISSION_PCT,
  PAYOUT_PENDING_DAYS,
  PAYOUT_VAT_PCT,
  isValidIban,
  payoutBreakdown,
  payoutPeriodLabel,
  type PayoutBalance,
  type PayoutBlock,
  type PayoutMethodView,
  type PayoutRow,
} from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import Parts from '../Parts';
import { apiErrorMessage } from '../../lib/apiError';
import { useSession } from '../../lib/session';
import { useFetchState, useOverride } from '../../lib/useFetchState';
import { useScrollLock } from '../../lib/useScrollLock';
import { ModalHeader, bodyStyle, errText, focusTrap, footerBtn, footerStyle, overlayStyle, panelStyle, sectionLabel } from '../appels/modalShell';

/** Cents shown when there are any (« 99,20 € »), whole euros otherwise (« 1 240 € »). */
const eur = (cents: number) => `${(cents / 100).toLocaleString('fr-FR', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })} €`;
const shortDate = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const longDate = (d: Date) => d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

const BLOCKED: Record<PayoutBlock, string> = {
  frozen: PAYOUTS_FROZEN_MESSAGE, // AD-12
  no_method: 'Ajoutez un IBAN pour retirer vos gains.',
  unverified: 'Votre IBAN est en cours de vérification.',
  in_flight: 'Un versement est déjà en cours.',
  pending: `Vos derniers gains sont en attente : disponibles ${PAYOUT_PENDING_DAYS} jours après chaque paiement.`,
  below_minimum: '', // names the minimum, below
  no_net: "Après l'ajustement de votre solde par l'équipe, il ne reste rien à verser pour l'instant : vos prochains gains le compenseront.", // AD-12
};
const blockedReason = (b: PayoutBalance) => (b.blocked === 'below_minimum' ? `Retrait possible à partir de ${eur(b.minimumCents)}.` : b.blocked ? BLOCKED[b.blocked] : null);

const STATUS: Record<PayoutRow['status'], { label: string; className: string }> = {
  upcoming: { label: 'À venir', className: 'ep-pay-status' },
  // AD-12: frozen before its transfer: it waits for the team.
  held: { label: 'Suspendu', className: 'ep-pay-status ep-pay-status--failed' },
  paid: { label: 'Versé', className: 'ep-pay-status ep-pay-status--paid' },
  failed: { label: 'Échec', className: 'ep-pay-status ep-pay-status--failed' },
  // The bank refused the provider's transfer: the money waits on the payout account until the IBAN is fixed.
  bank_failed: { label: 'Virement refusé', className: 'ep-pay-status ep-pay-status--failed' },
};

interface Loaded {
  balance: PayoutBalance;
  rows: PayoutRow[];
  nextCursor: string | null;
  /** undefined: it could not be read (the rest of the page still shows). */
  method: PayoutMethodView | null | undefined;
}

export default function VersementsClient() {
  const { account } = useSession();
  const feed = useFetchState<Loaded | null>(
    async () => {
      if (!account) return null;
      const [balance, page, m] = await Promise.all([api.getPayoutBalance(), api.getPayouts(), api.getPayoutMethod().catch(() => undefined)]);
      return { balance, rows: page.items, nextCursor: page.nextCursor, method: m?.method };
    },
    [account?.id],
  );
  const [data, setData] = useOverride(feed.data);
  const [dialog, setDialog] = useState<'withdraw' | 'method' | 'calendar' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);

  async function loadMore() {
    if (!data?.nextCursor) return;
    setLoadingMore(true);
    setMoreError(false);
    try {
      const page = await api.getPayouts(data.nextCursor);
      setData((prev) => prev && { ...prev, rows: [...prev.rows, ...page.items], nextCursor: page.nextCursor });
    } catch {
      setMoreError(true);
    }
    setLoadingMore(false);
  }

  if (feed.state === 'error') {
    return (
      <div role="alert" style={{ background: 'var(--surface)', borderRadius: 4, padding: '28px 16px', textAlign: 'center' }}>
        <p style={{ color: 'var(--red-text)', fontSize: 13, fontWeight: 700, margin: '0 0 12px' }}>Impossible de charger vos versements.</p>
        <button type="button" onClick={feed.retry} className="ep-btn-primary" style={{ minHeight: 44 }}>
          Réessayer
        </button>
      </div>
    );
  }
  if (!data) {
    return (
      <div role="status" aria-label="Chargement des versements…" className="ep-pay-top">
        {[0, 1].map((k) => (
          <div key={k} aria-hidden="true" className="ep-skeleton-delayed" style={{ height: 190, borderRadius: 4, background: 'var(--chip)', opacity: 0.5 }} />
        ))}
      </div>
    );
  }

  const { balance: b, method } = data;
  const reason = blockedReason(b);
  // This period's unpaid share, available and « en attente » alike: what the next payouts will carry.
  const unpaid = b.availableCents + b.pendingCents;
  // AD-12: an adjustment is paid as it is (no commission on a correction).
  const adjusted = b.breakdown.adjustmentCents;
  const upcoming: PayoutRow | null =
    unpaid > 0 && b.since
      ? { id: 'next', periodLabel: payoutPeriodLabel(b.since, new Date()), periodStart: b.since, periodEnd: new Date().toISOString(), ...payoutBreakdown(unpaid - adjusted, adjusted), status: 'upcoming', requestedAt: '', paidAt: null }
      : null;
  const rows = upcoming ? [upcoming, ...data.rows] : data.rows;

  return (
    <>
      {notice && (
        <p role="status" className="ep-rev-card ep-rev-pad" style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>
          {notice}
        </p>
      )}
      <div className="ep-pay-top">
        <section aria-labelledby="ep-pay-balance" className="ep-rev-card ep-pay-balance">
          <div id="ep-pay-balance" className="ep-rev-stat-label">
            Solde disponible
          </div>
          <div className="ep-pay-amount">{eur(b.availableCents)}</div>
          {b.pendingCents > 0 && (
            <div style={{ fontSize: 13, marginTop: 8 }}>
              <b>En attente : {eur(b.pendingCents)}</b>
              <span style={{ opacity: 0.85 }}> (disponible {PAYOUT_PENDING_DAYS} jours après chaque paiement)</span>
            </div>
          )}
          <div style={{ fontSize: 13, marginTop: 8, opacity: 0.85 }}>
            Prochain versement automatique le <b>{shortDate(b.nextScheduledDate)}</b>
          </div>
          <div style={{ marginTop: 16, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="ep-btn-primary ep-rev-action"
              disabled={!!reason}
              aria-describedby={reason ? 'ep-pay-why' : undefined}
              onClick={() => setDialog('withdraw')}
            >
              Retirer maintenant
            </button>
            <button type="button" className="ep-btn-secondary ep-rev-action" onClick={() => setDialog('calendar')}>
              Calendrier
            </button>
          </div>
          {reason && (
            <p id="ep-pay-why" style={{ margin: '10px 0 0', fontSize: 12, opacity: 0.85 }}>
              {reason}
            </p>
          )}
        </section>

        <section aria-labelledby="ep-pay-method" className="ep-rev-card ep-rev-pad">
          <div id="ep-pay-method" className="ep-rev-stat-label">
            Méthode de versement
          </div>
          {method === undefined ? (
            <p role="alert" style={{ ...errText, margin: '14px 0 0' }}>
              Impossible de charger votre méthode de versement.
            </p>
          ) : (
          <div className="ep-pay-method">
            <span aria-hidden="true" className="ep-pay-swatch" />
            <div style={{ minWidth: 0 }}>
              <b style={{ fontSize: 14 }}>Compte bancaire</b>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                {method ? (
                  <>
                    <span aria-hidden="true">IBAN {method.ibanMasked}</span>
                    <span className="ep-rev-sr">IBAN se terminant par {method.ibanMasked.replace(/^·+/, '')}</span>
                  </>
                ) : (
                  'Aucun IBAN enregistré'
                )}
              </div>
            </div>
            <button type="button" className="ep-btn-compact ep-btn-compact--secondary" style={{ marginLeft: 'auto', minHeight: 44 }} onClick={() => setDialog('method')}>
              {method ? 'Modifier' : 'Ajouter un IBAN'}
            </button>
          </div>
          )}
          {method && !method.verified && <Verification />}
          <p style={{ fontSize: 12, color: 'var(--muted)', margin: '13px 0 0', lineHeight: 1.6 }}>
            Commission plateforme <b style={{ color: 'var(--ink)' }}>{PAYOUT_COMMISSION_PCT} %</b> + TVA sur la commission, collectée automatiquement.
          </p>
        </section>
      </div>

      <section aria-labelledby="ep-pay-history" className="ep-rev-card">
        <h2 id="ep-pay-history" className="ep-rev-sr">
          Historique des versements
        </h2>
        {rows.length === 0 ? (
          <p className="ep-rev-empty">Aucun versement pour l&apos;instant</p>
        ) : (
          <table className="ep-rev-table" aria-labelledby="ep-pay-history" role="table">
            <thead role="rowgroup">
              <tr role="row">
                <th role="columnheader" scope="col">Période</th>
                <th role="columnheader" scope="col">Brut</th>
                <th role="columnheader" scope="col">Net versé</th>
                <th role="columnheader" scope="col">Statut</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {rows.map((r) => (
                <tr key={r.id} role="row" className="ep-row-hover">
                  <td role="cell" className="ep-rev-td-name">{r.periodLabel}</td>
                  <td role="cell" data-label="Brut">
                    {eur(r.grossCents)}
                    {/* AD-12: a correction paid with it, outside the fees: gross − fees + adjustment = net. */}
                    {r.adjustmentCents ? (
                      <div style={{ fontSize: 12 }}>
                        <Parts items={[`frais − ${eur(r.commissionCents + r.vatCents)}`, `ajustement ${r.adjustmentCents > 0 ? '+' : '−'} ${eur(Math.abs(r.adjustmentCents))}`]} />
                      </div>
                    ) : null}
                  </td>
                  <td role="cell" data-label="Net versé" className="ep-rev-td-mine">{eur(r.netCents)}</td>
                  <td role="cell" data-label="Statut">
                    <span className={STATUS[r.status].className}>{STATUS[r.status].label}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data.nextCursor && (
          <div style={{ padding: '12px 18px', borderTop: '1px solid var(--line)', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button type="button" onClick={() => void loadMore()} disabled={loadingMore} className="ep-btn-secondary" style={{ minHeight: 44, fontSize: 12, padding: '9px 16px' }}>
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

      {dialog === 'withdraw' && (
        <WithdrawDialog
          balance={b}
          onClose={() => setDialog(null)}
          onDone={async (row) => {
            setDialog(null);
            setNotice(`Retrait demandé : ${eur(row.netCents)} arrivent sur votre compte bancaire.`);
            const fresh = await api.getPayoutBalance().catch(() => null);
            setData((prev) => prev && { ...prev, balance: fresh ?? prev.balance, rows: [row, ...prev.rows] });
          }}
        />
      )}
      {dialog === 'method' && (
        <MethodDialog
          hasMethod={!!method}
          onClose={() => setDialog(null)}
          onSaved={async (m) => {
            setDialog(null);
            const fresh = await api.getPayoutBalance().catch(() => null);
            setData((prev) => prev && { ...prev, method: m, balance: fresh ?? prev.balance });
          }}
        />
      )}
      {dialog === 'calendar' && <CalendarDialog balance={b} onClose={() => setDialog(null)} />}
    </>
  );
}

/** « Vérification en cours », and the provider's identity check page, asked for only when the creator clicks. */
function Verification() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    setPending(true);
    setError(null);
    try {
      window.location.assign((await api.startPayoutVerification()).url);
    } catch (e) {
      setError(apiErrorMessage(e, "La vérification n'a pas pu démarrer. Réessayez dans un instant."));
      setPending(false);
    }
  }
  return (
    <div style={{ margin: '10px 0 0', fontSize: 12, lineHeight: 1.5, display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start' }}>
      <p style={{ margin: 0 }}>
        <b>Vérification en cours</b> : le prestataire de paiement confirme votre identité avant le premier versement.
      </p>
      <button type="button" onClick={() => void go()} disabled={pending} className="ep-btn-compact ep-btn-compact--dark" style={{ minHeight: 44 }}>
        Terminer la vérification
      </button>
      {error && (
        <p role="alert" style={{ ...errText, margin: 0 }}>
          {error}
        </p>
      )}
    </div>
  );
}

/** The dialog frame every « Versements » action shares (the redesign's modal shell). */
function Dialog({ id, title, width = 420, onClose, children, footer }: { id: string; title: string; width?: number; onClose: () => void; children: ReactNode; footer: ReactNode }) {
  useScrollLock();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div style={overlayStyle} onClick={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => (e.key === 'Escape' ? onClose() : focusTrap(e, ref))}
        style={{ ...panelStyle(width), outline: 'none' }}
      >
        <ModalHeader id={id} title={title} onClose={onClose} />
        <div style={bodyStyle}>{children}</div>
        <div style={footerStyle}>{footer}</div>
      </div>
    </div>
  );
}

function WithdrawDialog({ balance: b, onClose, onDone }: { balance: PayoutBalance; onClose: () => void; onDone: (row: PayoutRow) => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const k = b.breakdown;
  const lines: [string, string, boolean?][] = [
    ['Brut', eur(k.grossCents)],
    [`Commission (${PAYOUT_COMMISSION_PCT} %)`, `− ${eur(k.commissionCents)}`],
    [`TVA sur la commission (${PAYOUT_VAT_PCT} %)`, `− ${eur(k.vatCents)}`],
    // AD-12: a correction of the balance by the team, paid as it is.
    ...(k.adjustmentCents ? ([['Ajustement (sans commission)', `${k.adjustmentCents > 0 ? '+' : '−'} ${eur(Math.abs(k.adjustmentCents))}`]] as [string, string][]) : []),
    ['Net versé', eur(k.netCents), true],
  ];

  async function confirm() {
    setPending(true);
    setError(null);
    try {
      onDone(await api.withdrawPayout(b.availableCents)); // the balance confirmed (revenue + adjustments)
    } catch (e) {
      setError(apiErrorMessage(e, "Le retrait n'a pas pu être demandé. Réessayez."));
      setPending(false);
    }
  }

  return (
    <Dialog
      id="ep-pay-withdraw"
      title="Retirer maintenant"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className="ep-btn-secondary" style={{ ...footerBtn, minHeight: 44 }}>
            Annuler
          </button>
          <button type="button" onClick={() => void confirm()} disabled={pending} className="ep-btn-primary" style={{ ...footerBtn, minHeight: 44 }}>
            Confirmer le retrait
          </button>
        </>
      }
    >
      <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>Tout votre solde disponible est versé sur votre compte bancaire.</p>
      <dl aria-label="Détail du retrait" style={{ margin: 0 }}>
        {lines.map(([term, value, total]) => (
          <div key={term} className={`ep-pay-line${total ? ' ep-pay-line--total' : ''}`}>
            <dt>{term}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {error && (
        <p role="alert" style={errText}>
          {error}
        </p>
      )}
    </Dialog>
  );
}

function MethodDialog({ hasMethod, onClose, onSaved }: { hasMethod: boolean; onClose: () => void; onSaved: (m: PayoutMethodView | null) => void }) {
  const [iban, setIban] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (!isValidIban(iban)) return setError("Cet IBAN n'est pas valide : vérifiez-le.");
    setPending(true);
    setError(null);
    try {
      onSaved((await api.savePayoutMethod(iban)).method);
    } catch (e) {
      setError(apiErrorMessage(e, "L'IBAN n'a pas pu être enregistré. Réessayez."));
      setPending(false);
    }
  }

  return (
    <Dialog
      id="ep-pay-method-dialog"
      title="Méthode de versement"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className="ep-btn-secondary" style={{ ...footerBtn, minHeight: 44 }}>
            Annuler
          </button>
          <button type="submit" form="ep-pay-method-form" disabled={pending} className="ep-btn-primary" style={{ ...footerBtn, minHeight: 44 }}>
            Enregistrer
          </button>
        </>
      }
    >
      <form
        id="ep-pay-method-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        <p style={{ margin: 0, fontSize: 12, lineHeight: 1.5, color: 'var(--muted)' }}>
          {hasMethod ? 'Le nouvel IBAN remplace le précédent pour les prochains versements.' : 'Vos versements arrivent sur ce compte bancaire.'} Il est transmis à notre prestataire de paiement : nous n&apos;en gardons que les 4 derniers chiffres.
        </p>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={sectionLabel}>IBAN</span>
          <input
            className="ep-input"
            value={iban}
            onChange={(e) => setIban(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            inputMode="text"
            placeholder="FR76 3000 6000 0112 3456 7890 189"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'ep-pay-iban-error' : undefined}
            style={{ minHeight: 44, fontSize: 15, letterSpacing: '0.04em' }}
          />
        </label>
        {error && (
          <p id="ep-pay-iban-error" role="alert" style={errText}>
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}

function CalendarDialog({ balance: b, onClose }: { balance: PayoutBalance; onClose: () => void }) {
  const first = new Date(b.nextScheduledDate);
  const dates = [0, 1, 2].map((n) => new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + n, 1)));
  return (
    <Dialog
      id="ep-pay-calendar"
      title="Calendrier des versements"
      onClose={onClose}
      footer={
        <button type="button" onClick={onClose} className="ep-btn-secondary" style={{ ...footerBtn, minHeight: 44 }}>
          Fermer
        </button>
      }
    >
      <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>
        Le 1er de chaque mois, votre part des revenus du mois précédent est versée automatiquement, à partir de {eur(b.minimumCents)} (en dessous, elle s&apos;ajoute au mois suivant).
      </p>
      <ul aria-label="Prochains versements automatiques" style={{ margin: 0, padding: 0, listStyle: 'none' }}>
        {dates.map((d) => (
          <li key={d.toISOString()} className="ep-pay-line">
            {longDate(d)}
          </li>
        ))}
      </ul>
      <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)', lineHeight: 1.5 }}>« Retirer maintenant » verse tout le solde disponible sans attendre.</p>
    </Dialog>
  );
}
