'use client';

// AD-12 « Finances » › « Par personne »: one person's money, as payer (payments, donations, subscriptions running) and
// as creator (balance, payout method read-only with the IBAN masked, payouts, freeze, adjustments), with the actions on
// it (« Geler les versements » / « Réactiver », « Ajuster le solde », « Résilier » a subscription) and the history of
// the admins' actions. Reached from the AD-6 user list (« Finances ») or the search here. The read is logged (AD-10).
import { useState } from 'react';
import Link from 'next/link';
import { ADJUSTMENT_MAX_CENTS, FINANCE_SELF_ACTION_MESSAGE, type FinanceSubscription, type PayoutRow } from '@encre-et-plume/shared';
import { adjustBalance, cancelSubscriptionAsAdmin, getFinanceUserSummary } from '../../../lib/api';
import { useFetchState } from '../../../lib/useFetchState';
import { useSession } from '../../../lib/session';
import Parts from '../../Parts';
import Toast from '../../Toast';
import { PersonSearch } from '../ActionLogAdmin';
import { FinanceActionDialog, ListState, Pill, Timeline, euros, financeChanged, fmtDay } from './shared';
import { Section, useToast } from './TransactionsView';
import { FreezeDialog } from './PayoutsView';
import { signed } from './AdjustmentsView';

const PAYOUT_STATUS: Record<PayoutRow['status'], string> = { upcoming: 'À venir', held: 'Suspendu', paid: 'Versé', failed: 'Échec', bank_failed: 'Virement refusé' };
const SUB_STATUS: Record<FinanceSubscription['status'], string> = { pending: 'En attente de paiement', active: 'Actif', past_due: 'Paiement en échec', cancelled: 'Résilié' };

export function FinancePersonPicker() {
  return (
    <div>
      <p style={{ fontSize: 13, color: 'var(--muted)', margin: '0 0 10px' }}>Paiements, abonnements, solde, versements et ajustements d&apos;une personne.</p>
      <PersonSearch id="finance-summary-person" hrefOf={(p) => `/admin/finances/utilisateurs/${p.id}`} />
    </div>
  );
}

type Acting = { kind: 'freeze' | 'unfreeze' | 'adjust' } | { kind: 'cancel'; sub: FinanceSubscription };

export default function UserFinanceView({ id }: { id: string }) {
  const { state, data, error, retry } = useFetchState(() => getFinanceUserSummary(id), [id]);
  const [acting, setActing] = useState<Acting | null>(null);
  const { toast, say } = useToast();
  const me = useSession().account?.id;
  const done = (m: string) => {
    setActing(null);
    say(m);
    retry();
  };

  if (state === 'error') {
    const missing = (error as { statusCode?: number } | null)?.statusCode === 404;
    return missing ? <ListState state="empty" label="cette fiche" empty="Compte introuvable." retry={retry} /> : <ListState state="error" label="cette fiche financière" empty="" retry={retry} />;
  }
  if (!data) return <ListState state="loading" label="cette fiche financière" empty="" retry={retry} />;
  const { person, balance } = data;
  const creator = { id: person.id, name: person.displayName };
  // No self-service: one's own money is another admin's to act on (the API refuses it too).
  const mine = person.id === me;

  return (
    <div>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: 10, marginBottom: 12 }}>
        <h3 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 22, textTransform: 'uppercase', margin: 0, overflowWrap: 'anywhere' }}>
          {person.displayName}
          {data.freeze && (
            <>
              {' '}
              <Pill strong>Versements gelés</Pill>
            </>
          )}
        </h3>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
          <Link href={`/admin/finances?userId=${person.id}`} style={{ minHeight: 44, display: 'inline-flex', alignItems: 'center' }}>
            Voir ses transactions
          </Link>
          <Link href={`/admin/journal/${person.id}`} style={{ minHeight: 44, display: 'inline-flex', alignItems: 'center' }}>
            Journal d&apos;activité
          </Link>
        </div>
      </div>
      <p style={{ margin: '0 0 14px', color: 'var(--muted)', overflowWrap: 'anywhere' }}>{person.email}</p>

      <ul className="ep-rev-stats" aria-label="En bref">
        <Stat label="Paiements effectués" value={euros(data.payments.totalCents)} detail={`${data.payments.count} paiement${data.payments.count > 1 ? 's' : ''}, ${euros(data.payments.refundedCents)} remboursés`} />
        <Stat label="Dons envoyés" value={euros(data.donations.totalCents)} detail={`${data.donations.count} don${data.donations.count > 1 ? 's' : ''}`} />
        <Stat label="Solde disponible" value={euros(balance.availableCents)} detail={`${euros(balance.pendingCents)} en attente`} />
      </ul>

      <Section title="Versements">
        <p style={{ margin: '0 0 8px' }}>
          <Parts
            items={[
              data.method ? `IBAN ${data.method.ibanMasked}` : 'Aucun IBAN enregistré',
              data.method ? (data.method.verified ? 'vérifié' : 'en cours de vérification') : null,
              `prochain versement automatique le ${fmtDay(balance.nextScheduledDate)}`,
            ]}
          />
        </p>
        {data.freeze && (
          <p style={{ margin: '0 0 8px', overflowWrap: 'anywhere' }}>
            <Parts items={[`Gelés : ${data.freeze.reason}`, `le ${fmtDay(data.freeze.frozenAt)}`, data.freeze.frozenBy ? `par ${data.freeze.frozenBy}` : null]} />
          </p>
        )}
        {mine ? (
          <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--muted)' }}>{FINANCE_SELF_ACTION_MESSAGE}</p>
        ) : (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '0 0 12px' }}>
          {data.freeze ? (
            <button type="button" className="ep-btn-success" onClick={() => setActing({ kind: 'unfreeze' })} style={{ minHeight: 44, padding: '0 16px' }}>
              Réactiver
            </button>
          ) : (
            <button type="button" className="ep-btn-danger-outline" onClick={() => setActing({ kind: 'freeze' })} style={{ minHeight: 44, padding: '0 16px' }}>
              Geler les versements
            </button>
          )}
          <button type="button" className="ep-btn-dark" onClick={() => setActing({ kind: 'adjust' })} style={{ minHeight: 44, padding: '0 16px' }}>
            Ajuster le solde
          </button>
        </div>
        )}
        {data.payouts.length === 0 ? (
          <p style={{ margin: 0, color: 'var(--muted)' }}>Aucun versement.</p>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {data.payouts.map((p) => (
              <li key={p.id} style={{ padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
                <Parts items={[p.periodLabel, `${euros(p.netCents)} net`, PAYOUT_STATUS[p.status]]} />
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Abonnements en cours">
        {data.subscriptions.length === 0 ? (
          <p style={{ margin: 0, color: 'var(--muted)' }}>Aucun abonnement en cours.</p>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {data.subscriptions.map((s) => (
              <li key={s.id} style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '8px 0', borderBottom: '1px solid var(--line)' }}>
                <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  <Parts items={[s.recipient ?? 'Soutien fermé', `palier ${s.tierName}`, `${euros(s.priceCents)} par mois`]} />
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    {SUB_STATUS[s.status]}
                    {s.currentPeriodEnd ? `, payé jusqu'au ${fmtDay(s.currentPeriodEnd)}` : ''}
                  </div>
                </div>
                {!mine && (s.status === 'active' || s.status === 'past_due') && (
                  <button type="button" className="ep-btn-danger-outline" aria-label={`Résilier l'abonnement à ${s.recipient ?? 'ce soutien'}`} onClick={() => setActing({ kind: 'cancel', sub: s })} style={{ minHeight: 44, padding: '0 14px' }}>
                    Résilier
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Ajustements">
        {data.adjustments.length === 0 ? (
          <p style={{ margin: 0, color: 'var(--muted)' }}>Aucun ajustement.</p>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {data.adjustments.map((a) => (
              <li key={a.id} style={{ padding: '6px 0', borderBottom: '1px solid var(--line)', overflowWrap: 'anywhere' }}>
                <Parts items={[signed(a.amountCents), a.reason, fmtDay(a.createdAt), a.admin ? `par ${a.admin}` : null]} />
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Actions de l'administration">
        <Timeline entries={data.timeline} label={`Actions de l'administration sur l'argent de ${person.displayName}`} />
      </Section>

      {(acting?.kind === 'freeze' || acting?.kind === 'unfreeze') && <FreezeDialog creator={creator} unfreeze={acting.kind === 'unfreeze'} onClose={() => setActing(null)} onDone={done} />}
      {acting?.kind === 'adjust' && (
        <FinanceActionDialog
          title="Ajuster le solde"
          lines={[
            <>
              Corriger le solde de versements de <b>{person.displayName}</b> (disponible : {euros(balance.availableCents)}).
            </>,
            "Un montant positif crédite, un montant négatif retire. L'ajustement compte tout de suite, versé tel quel, sans commission ni TVA (une correction n'est pas un revenu), et ne se modifie plus : une correction est un nouvel ajustement.",
          ]}
          amount={{
            label: 'Montant en euros (par exemple 12,50 ou -12,50)',
            max: ADJUSTMENT_MAX_CENTS,
            required: true,
            signed: true,
            preview: (cents) => `Nouveau solde disponible : ${euros(balance.availableCents + cents)}`,
          }}
          confirmLabel="Ajuster le solde"
          intent="primary"
          onConfirm={async (i) => {
            await adjustBalance(person.id, { amountCents: i.amountCents!, reason: i.reason, idempotencyKey: i.idempotencyKey });
            financeChanged();
            done(`Solde de ${person.displayName} ajusté de ${signed(i.amountCents!)}.`);
          }}
          onClose={() => setActing(null)}
        />
      )}
      {acting?.kind === 'cancel' && (
        <FinanceActionDialog
          title="Résilier l'abonnement"
          lines={[
            <>
              Résilier pour <b>{person.displayName}</b> l&apos;abonnement à {acting.sub.recipient ?? 'ce soutien'} ({euros(acting.sub.priceCents)} par mois).
            </>,
            acting.sub.status === 'active' && acting.sub.currentPeriodEnd
              ? `Il ne se renouvelle plus ; l'accès court jusqu'au ${fmtDay(acting.sub.currentPeriodEnd)}. Rien n'est remboursé.`
              : "Il s'arrête tout de suite. Rien n'est remboursé.",
            'Le motif est envoyé à la personne.',
          ]}
          confirmLabel="Résilier"
          intent="danger"
          onConfirm={async (i) => {
            await cancelSubscriptionAsAdmin(acting.sub.id, { reason: i.reason, idempotencyKey: i.idempotencyKey });
            done('Abonnement résilié : la personne est prévenue.');
          }}
          onClose={() => setActing(null)}
        />
      )}
      <Toast message={toast} />
    </div>
  );
}

function Stat({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <li className="ep-rev-stat">
      <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.03em' }}>{label}</div>
      <div style={{ fontFamily: 'var(--font-display)', fontSize: 24, margin: '4px 0' }}>{value}</div>
      <div style={{ fontSize: 12, color: 'var(--muted)' }}>{detail}</div>
    </li>
  );
}
