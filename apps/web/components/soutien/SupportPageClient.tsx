'use client';

// MR-1 « Paliers & récompenses », the support page of one scope (a work's project, or a creator). The
// redesign draws the work page's « Soutenir » as a chooser modal (SupportChooser, used by the work hero,
// the aside and the reader paywall); it draws no support PAGE. This page holds what the chooser cannot:
// the owner's tier editor, the provider's checkout return (?paiement=ok|annule) and the entry points the
// redesign does not draw (profile and illustration menus). It is the prototype's « Paliers & récompenses »
// section in the redesign tokens, with the chooser's option-card idiom (TierCard.tsx).
// Flow: choose a tier → confirm → the provider's hosted payment page (or « paiement simulé » with no
// key) → back here. Activation is asynchronous (webhook → queue → worker), so « ok » polls a bounded
// number of times until the subscription is active.
// MR-3 « Soutien libre »: a one-off donation section (the chooser's drawn option, as a section here: the
// profile scope has no chooser), back with ?don=ok|annule. The provider only sends the donor back to
// « ok » once it accepted the payment, so the thanks need no poll.
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { SupportScope, SupportTierDto, SupportTierInput, SupportTiersResponse } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useFetchState, useOverride } from '../../lib/useFetchState';
import { useSession } from '../../lib/session';
import { useScrollLock } from '../../lib/useScrollLock';
import BackButton from '../BackButton';
import { CheckIcon, PlusIcon } from '../icons';
import { PerkList, TierCard, tierPrice } from './TierCard';
import WithdrawalWaiver from './WithdrawalWaiver';
import { ModalHeader, bodyStyle, errText, focusTrap, footerBtn, footerStyle, overlayStyle, panelStyle } from '../appels/modalShell';
import TierEditorModal from './TierEditorModal';
import GoalsSection from './GoalsSection';
import SubscribersSection from './SubscribersSection';
import { DonationFields, parseDonation } from './DonationFields';

export type SupportPageScope = 'oeuvre' | 'profil';
const API_SCOPE: Record<SupportPageScope, SupportScope> = { oeuvre: 'project', profil: 'profile' };
const POLL_TRIES = 10;

interface Loaded {
  title: string;
  page: SupportTiersResponse;
}

const eyebrow: React.CSSProperties = {
  fontSize: 10,
  letterSpacing: '.16em',
  textTransform: 'uppercase',
  color: 'var(--muted2)',
  fontWeight: 700,
};
const panel: React.CSSProperties = { background: 'var(--surface)', borderRadius: 4, padding: 17 };
const okDisc: React.CSSProperties = {
  width: 30,
  height: 30,
  borderRadius: '50%',
  background: 'var(--green)',
  color: '#fff',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flex: 'none',
};
const sectionTitle: React.CSSProperties = { fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 22, textTransform: 'uppercase', margin: 0 };
const sectionHead: React.CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  gap: 10,
  flexWrap: 'wrap',
  borderBottom: '2px solid var(--ink)',
  paddingBottom: 9,
};

export default function SupportPageClient({
  scope,
  slug,
  paiement,
  don,
  pollMs = 1500,
}: {
  scope: SupportPageScope;
  slug: string;
  /** The provider's return: `ok` (paid, confirmation pending) or `annule`. */
  paiement?: string;
  /** MR-3: the provider's return from a donation checkout: `ok` or `annule`. */
  don?: string;
  /** Test seam: the confirmation poll interval. */
  pollMs?: number;
}) {
  const router = useRouter();
  const { account } = useSession();
  const apiScope = API_SCOPE[scope];

  const load = useCallback(async (): Promise<Loaded> => {
    const target =
      scope === 'oeuvre'
        ? await api.getWork(slug).then((w) => ({ id: w.id, title: w.title }))
        : await api.getProfile(slug).then((p) => ({ id: p.userId, title: p.displayName }));
    return { title: target.title, page: await api.getSupportTiers(apiScope, target.id) };
  }, [scope, slug, apiScope]);
  // `account` in the deps: signing in changes canEdit / mySubscription.
  const { state, data, retry } = useFetchState(load, [load, account?.id]);
  const [loaded, setLoaded] = useOverride<Loaded | null>(data);
  const setPage = (page: SupportTiersResponse) => setLoaded((prev) => (prev ? { ...prev, page } : prev));

  const [selected, setSelected] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [editing, setEditing] = useState<SupportTierDto | 'new' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // ?paiement=ok — wait (bounded) for the worker to activate the subscription.
  const [pollsLeft, setPollsLeft] = useState(paiement === 'ok' ? POLL_TRIES : 0);
  const active = loaded?.page.mySubscription?.status === 'active';
  useEffect(() => {
    if (!loaded || active || pollsLeft <= 0) return;
    const timer = setTimeout(async () => {
      try {
        setPage(await api.getSupportTiers(apiScope, loaded.page.scopeId));
      } catch {
        // a failed poll just uses up one try
      }
      setPollsLeft((n) => n - 1);
    }, pollMs);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, active, pollsLeft]);

  if (state === 'error') {
    return (
      <main style={{ maxWidth: 1080, margin: '0 auto', padding: '28px 20px 60px' }}>
        <div role="alert" className="ep-card" style={{ padding: '28px 16px', textAlign: 'center' }}>
          <p style={{ color: 'var(--red-text)', fontSize: 13, fontWeight: 700, margin: '0 0 12px' }}>Impossible de charger les paliers.</p>
          <button type="button" onClick={retry} className="ep-btn-primary">
            Réessayer
          </button>
        </div>
      </main>
    );
  }

  const page = loaded?.page ?? null;
  const tiers = page?.tiers ?? [];
  const mine = page?.mySubscription ?? null;
  const myTier = mine ? tiers.find((t) => t.id === mine.tierId) ?? null : null;
  const chosen = tiers.find((t) => t.id === selected) ?? null;
  // MR-4: a subscription the supporter holds (renewing, failing, or cancelled while it runs) is managed
  // in « Mes abonnements », never doubled by a second checkout.
  const held = !!mine && mine.status !== 'pending';
  const canSubscribe = !!page && !page.canEdit && !held;

  const signIn = () => router.push(`/connexion?redirect=${encodeURIComponent(`/soutenir/${scope}/${slug}`)}`);

  function subscribe() {
    if (!account) return signIn();
    setConfirming(true);
  }

  async function ownerAction(run: () => Promise<SupportTiersResponse>) {
    setActionError(null);
    try {
      setPage(await run());
    } catch (e) {
      setActionError(apiErrorMessage(e));
    }
  }

  async function saveTier(input: SupportTierInput) {
    if (!page) return;
    const res =
      editing && editing !== 'new'
        ? await api.updateSupportTier(editing.id, input)
        : await api.createSupportTier({ scope: page.scope, scopeId: page.scopeId, ...input });
    setPage(res);
    setEditing(null);
  }

  return (
    <main style={{ maxWidth: 1080, margin: '0 auto', padding: '22px 20px 60px', display: 'flex', flexDirection: 'column', gap: 22 }}>
      <BackButton fallbackHref={scope === 'oeuvre' ? `/oeuvre/${slug}` : `/${slug}`} fallbackLabel={scope === 'oeuvre' ? "Retour à l'œuvre" : 'Retour au profil'} />

      <header style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ ...eyebrow, color: 'var(--red-text)' }}>Soutenir</div>
        <h1 className="ep-page-title" style={{ overflowWrap: 'anywhere' }}>{loaded?.title ?? ' '}</h1>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55, color: 'var(--muted)', maxWidth: 620 }}>
          {scope === 'oeuvre'
            ? 'Un abonnement mensuel au projet : les revenus sont répartis entre les membres du groupe selon les parts déclarées.'
            : "Un abonnement mensuel à l'artiste, distinct du soutien de ses projets."}
        </p>
      </header>

      {((paiement === 'annule' && !active) || don === 'annule') && (
        <p role="status" style={{ ...panel, margin: 0, fontSize: 13, fontWeight: 700 }}>
          Paiement annulé : aucun montant n&apos;a été prélevé.
        </p>
      )}

      {don === 'ok' && (
        <div role="status" style={{ ...panel, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span aria-hidden="true" style={okDisc}>
              <CheckIcon size={15} />
            </span>
            <b style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 20, textTransform: 'uppercase' }}>Merci pour votre don !</b>
          </div>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)' }}>Votre paiement a bien été pris en compte.</p>
        </div>
      )}

      {paiement === 'ok' && page && (
        <div role="status" style={{ ...panel, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {active && myTier ? (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span aria-hidden="true" style={okDisc}>
                  <CheckIcon size={15} />
                </span>
                <b style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 20, textTransform: 'uppercase' }}>Merci pour votre soutien !</b>
              </div>
              <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)' }}>
                Votre palier <b style={{ color: 'var(--ink)' }}>{myTier.name}</b> est actif. Vos récompenses :
              </p>
              <PerkList perks={myTier.perks} label="Vos récompenses" />
            </>
          ) : (
            <p style={{ margin: 0, fontSize: 13, fontWeight: 700 }}>
              {pollsLeft > 0
                ? 'Paiement reçu, confirmation en cours…'
                : 'La confirmation prend plus de temps que prévu : elle apparaîtra ici dès sa réception.'}
            </p>
          )}
        </div>
      )}

      {held && myTier && paiement !== 'ok' && (
        <p style={{ ...panel, margin: 0, fontSize: 13, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          {/* « Suspendu » for a failed renewal only (past_due, access over), never a renewal in flight. */}
          {mine?.status !== 'past_due' || mine.access ? (
            <span>
              Vous soutenez {loaded?.title} : palier <b>{myTier.name}</b>, {tierPrice(myTier.priceCents)} par mois.
            </span>
          ) : (
            <span>Le dernier paiement de votre abonnement n&apos;est pas passé : l&apos;accès est suspendu.</span>
          )}
          <Link href="/mes-abonnements" className="ep-btn-secondary" style={{ fontSize: 12, padding: '8px 14px', minHeight: 44, display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>
            Gérer mon abonnement
          </Link>
        </p>
      )}

      <section aria-labelledby="ep-tiers-title" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={sectionHead}>
          <h2 id="ep-tiers-title" style={sectionTitle}>
            Paliers &amp; récompenses
          </h2>
          <span style={{ fontSize: 13, color: 'var(--muted2)' }}>ce que reçoivent les personnes abonnées</span>
        </div>

        {actionError && (
          <p role="alert" style={{ ...errText, margin: 0 }}>
            {actionError}
          </p>
        )}

        {state === 'loading' && !page ? (
          <p role="status" style={{ margin: 0, fontSize: 13, color: 'var(--muted)' }}>
            Chargement des paliers…
          </p>
        ) : tiers.length === 0 ? (
          <div className="ep-card" style={{ padding: '30px 16px', textAlign: 'center' }}>
            <p style={{ color: 'var(--muted)', fontSize: 14, margin: 0 }}>Aucun palier proposé pour l&apos;instant.</p>
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 260px), 1fr))', gap: 16 }}>
            {tiers.map((t, i) => (
              <TierCard
                key={t.id}
                tier={t}
                selected={selected === t.id}
                current={held && mine?.tierId === t.id}
                onChoose={canSubscribe ? () => setSelected(selected === t.id ? null : t.id) : undefined}
                owner={
                  page?.canEdit
                    ? {
                        onEdit: () => setEditing(t),
                        onMove: i > 0 || i < tiers.length - 1 ? (to) => void ownerAction(() => api.updateSupportTier(t.id, { order: to })) : undefined,
                        index: i,
                        last: i === tiers.length - 1,
                        onDelete: () => ownerAction(() => api.deleteSupportTier(t.id)),
                      }
                    : undefined
                }
              />
            ))}
          </div>
        )}

        {page?.canEdit && (
          <button
            type="button"
            onClick={() => setEditing('new')}
            className="ep-btn-secondary"
            style={{ borderStyle: 'dashed', padding: 14, minHeight: 44, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 7 }}
          >
            <PlusIcon size={13} />
            Ajouter un palier
          </button>
        )}
      </section>

      {page?.canEdit && <SubscribersSection scope={page.scope} scopeId={page.scopeId} title={loaded?.title ?? ''} />}

      {page && !page.canEdit && page.acceptsDonations && <LibreSection page={page} signedIn={!!account} onSignIn={signIn} />}

      {page && <GoalsSection scope={page.scope} scopeId={page.scopeId} />}

      {canSubscribe && chosen && (
        <div
          style={{
            ...panel,
            position: 'sticky',
            bottom: 12,
            border: '1px solid var(--ink)',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <span style={{ fontSize: 13, flex: '1 1 200px' }}>
            Palier <b>{chosen.name}</b> : {tierPrice(chosen.priceCents)} par mois
          </span>
          <button type="button" onClick={subscribe} className="ep-btn-primary" style={{ minHeight: 44, padding: '10px 22px' }}>
            S&apos;abonner
          </button>
        </div>
      )}

      {confirming && chosen && page && (
        <ConfirmDialog
          tier={chosen}
          title={loaded?.title ?? ''}
          onClose={() => setConfirming(false)}
          onConfirm={async () => {
            const { checkoutUrl } = await api.createSubscription({ scope: page.scope, scopeId: page.scopeId, tierId: chosen.id, withdrawalWaiver: true });
            window.location.assign(checkoutUrl);
          }}
        />
      )}

      {editing && <TierEditorModal initial={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSave={saveTier} />}
    </main>
  );
}

/** MR-3 « Soutien libre »: amount + optional message, then the provider's one-off payment page. */
function LibreSection({ page, signedIn, onSignIn }: { page: SupportTiersResponse; signedIn: boolean; onSignIn: () => void }) {
  const [amount, setAmount] = useState('');
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only a refused amount flags the field; a payment error is not the amount's fault.
  const [amountInvalid, setAmountInvalid] = useState(false);

  async function give() {
    if (!signedIn) return onSignIn();
    const don = parseDonation(amount);
    setAmountInvalid('error' in don);
    if ('error' in don) return setError(don.error);
    setPending(true);
    setError(null);
    try {
      const { checkoutUrl } = await api.createDonation({
        scope: page.scope,
        scopeId: page.scopeId,
        amountCents: don.cents,
        message: message.trim() || undefined,
      });
      window.location.assign(checkoutUrl);
    } catch (e) {
      setError(apiErrorMessage(e, "Le paiement n'a pas pu démarrer. Réessayez."));
      setPending(false);
    }
  }

  return (
    <section aria-labelledby="ep-libre-title" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={sectionHead}>
        <h2 id="ep-libre-title" style={sectionTitle}>
          Soutien libre
        </h2>
        <span style={{ fontSize: 13, color: 'var(--muted2)' }}>une fois, du montant que vous voulez</span>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void give();
        }}
        style={{ ...panel, display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 520 }}
      >
        <DonationFields amount={amount} message={message} onAmount={setAmount} onMessage={setMessage} invalid={amountInvalid} />
        <p style={{ margin: 0, fontSize: 12, lineHeight: 1.55, color: 'var(--muted)' }}>
          Un paiement unique, sur la page sécurisée de notre prestataire : vos coordonnées bancaires ne passent jamais par Encre &amp; Plume.
        </p>
        {error && (
          <p role="alert" style={{ ...errText, margin: 0 }}>
            {error}
          </p>
        )}
        {/* Dark, not red: the sticky « S'abonner » stays the page's one red CTA. */}
        <button type="submit" disabled={pending} className="ep-btn-dark" style={{ alignSelf: 'flex-start', minHeight: 44, padding: '10px 22px' }}>
          Faire un don
        </button>
      </form>
    </section>
  );
}

function ConfirmDialog({
  tier,
  title,
  onClose,
  onConfirm,
}: {
  tier: SupportTierDto;
  title: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  useScrollLock();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [waived, setWaived] = useState(false); // MR-7: the express request for immediate access, before the payment
  useEffect(() => dialogRef.current?.focus(), []);

  async function go() {
    setPending(true);
    setError(null);
    try {
      await onConfirm(); // navigates away on success
    } catch (e) {
      setError(apiErrorMessage(e, "Le paiement n'a pas pu démarrer. Réessayez."));
      setPending(false);
    }
  }

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ep-sub-confirm-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => (e.key === 'Escape' ? onClose() : focusTrap(e, dialogRef))}
        style={{ ...panelStyle(360), outline: 'none' }}
      >
        <ModalHeader id="ep-sub-confirm-title" title="Confirmer votre soutien" onClose={onClose} />
        <div style={bodyStyle}>
          <div style={{ border: '1px solid var(--red)', background: 'var(--red-soft)', borderRadius: 4, padding: 11, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <b style={{ fontSize: 13, color: 'var(--red-text)' }}>
              {tierPrice(tier.priceCents)} / mois : {tier.name}
            </b>
            <span style={{ fontSize: 11, color: 'var(--muted)' }}>{title}</span>
          </div>
          <p style={{ margin: 0, fontSize: 12, lineHeight: 1.55, color: 'var(--muted)' }}>
            Le montant est prélevé chaque mois. Le paiement se fait sur la page sécurisée de notre prestataire : vos coordonnées bancaires ne passent jamais par Encre &amp; Plume.
          </p>
          <WithdrawalWaiver checked={waived} onChange={setWaived} />
          {error && (
            <p role="alert" style={errText}>
              {error}
            </p>
          )}
        </div>
        <div style={footerStyle}>
          <button type="button" onClick={onClose} className="ep-btn-secondary" style={footerBtn}>
            Annuler
          </button>
          <button type="button" onClick={() => void go()} disabled={pending || !waived} className="ep-btn-primary" style={footerBtn}>
            Continuer vers le paiement
          </button>
        </div>
      </div>
    </div>
  );
}
