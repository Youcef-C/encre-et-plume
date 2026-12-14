'use client';

// MR-1 « Paliers & récompenses » — the support page of one scope (a work's project, or a creator).
// The redesign draws no support PAGE (only the work page's small « Soutenir » chooser modal), so this
// is the prototype's « Paliers & récompenses » section redrawn with the redesign tokens, reusing the
// chooser modal's option-card idiom (1px line, the chosen one red-bordered on --red-soft). Induced
// deviation (story: an entry point « opens the support page for that scope », with subscriber counts,
// perk lists, POPULAIRE and an owner editor the chooser cannot hold) — see the MR-1 report.
// Flow: choose a tier → confirm → the provider's hosted payment page (or « paiement simulé » with no
// key) → back here with ?paiement=ok|annule. Activation is asynchronous (webhook → queue → worker), so
// « ok » polls a bounded number of times until the subscription is active.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { SupportScope, SupportTierDto, SupportTierInput, SupportTiersResponse } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useFetchState, useOverride } from '../../lib/useFetchState';
import { useSession } from '../../lib/session';
import { useScrollLock } from '../../lib/useScrollLock';
import { formatPrice } from '../../lib/work';
import BackButton from '../BackButton';
import { ArrowUpIcon, CheckIcon, PlusIcon } from '../icons';
import { ModalHeader, bodyStyle, errText, focusTrap, footerBtn, footerStyle, overlayStyle, panelStyle } from '../appels/modalShell';
import TierEditorModal from './TierEditorModal';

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
const tierCount = (n: number) => `${n} soutien${n > 1 ? 's' : ''}`;

export default function SupportPageClient({
  scope,
  slug,
  paiement,
  pollMs = 1500,
}: {
  scope: SupportPageScope;
  slug: string;
  /** The provider's return: `ok` (paid, confirmation pending) or `annule`. */
  paiement?: string;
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
  const canSubscribe = !!page && !page.canEdit && !active;

  function subscribe() {
    if (!account) {
      router.push('/connexion');
      return;
    }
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

      {paiement === 'annule' && !active && (
        <p role="status" style={{ ...panel, margin: 0, fontSize: 13, fontWeight: 700 }}>
          Paiement annulé : aucun montant n&apos;a été prélevé.
        </p>
      )}

      {paiement === 'ok' && page && (
        <div role="status" style={{ ...panel, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {active && myTier ? (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span aria-hidden="true" style={{ width: 30, height: 30, borderRadius: '50%', background: 'var(--green)', color: '#fff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}>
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

      {active && myTier && paiement !== 'ok' && (
        <p style={{ ...panel, margin: 0, fontSize: 13 }}>
          Vous soutenez {loaded?.title} : palier <b>{myTier.name}</b>, {formatPrice(myTier.priceCents)} par mois.
        </p>
      )}

      <section aria-labelledby="ep-tiers-title" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', borderBottom: '2px solid var(--ink)', paddingBottom: 9 }}>
          <h2 id="ep-tiers-title" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 22, textTransform: 'uppercase', margin: 0 }}>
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
                current={active && mine?.tierId === t.id}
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
            Palier <b>{chosen.name}</b> : {formatPrice(chosen.priceCents)} par mois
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
            const { checkoutUrl } = await api.createSubscription({ scope: page.scope, scopeId: page.scopeId, tierId: chosen.id });
            window.location.assign(checkoutUrl);
          }}
        />
      )}

      {editing && <TierEditorModal initial={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSave={saveTier} />}
    </main>
  );
}

function PerkList({ perks, label }: { perks: string[]; label: string }) {
  return (
    <ul aria-label={label} style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
      {perks.map((perk, i) => (
        <li key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
          <CheckIcon size={13} style={{ color: 'var(--green-text)', flex: 'none', marginTop: 2 }} />
          <span>{perk}</span>
        </li>
      ))}
    </ul>
  );
}

function TierCard({
  tier,
  selected,
  current,
  onChoose,
  owner,
}: {
  tier: SupportTierDto;
  selected: boolean;
  current: boolean;
  onChoose?: () => void;
  owner?: { onEdit: () => void; onMove?: (to: number) => void; index: number; last: boolean; onDelete: () => Promise<void> };
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const nameId = `ep-tier-${tier.id}`;
  const price = formatPrice(tier.priceCents);
  const highlighted = selected || current;

  return (
    <article
      aria-labelledby={nameId}
      style={{
        position: 'relative',
        background: highlighted ? 'var(--red-soft)' : 'var(--surface)',
        border: `1px solid ${highlighted ? 'var(--red)' : 'var(--line)'}`,
        borderRadius: 4,
        padding: '18px 17px 15px',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      {tier.popular && (
        <span
          style={{
            position: 'absolute',
            top: -9,
            left: 14,
            fontSize: 10,
            fontWeight: 700,
            letterSpacing: '.08em',
            background: 'var(--red)',
            color: '#fff',
            borderRadius: 4,
            padding: '2px 8px',
          }}
        >
          POPULAIRE
        </span>
      )}
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 9 }}>
        <h3 id={nameId} style={{ margin: 0, fontSize: 16, fontWeight: 700, overflowWrap: 'anywhere' }}>
          {tier.name}
        </h3>
        <span style={{ marginLeft: 'auto', whiteSpace: 'nowrap', color: 'var(--red-text)' }}>
          <span style={{ fontFamily: 'var(--font-display)', fontSize: 24 }}>{price}</span>
          <span style={{ fontSize: 12, color: 'var(--muted2)', fontWeight: 700 }}> /mois</span>
        </span>
      </div>
      <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted2)' }}>{tierCount(tier.subscriberCount)}</div>
      {tier.perks.length > 0 && <PerkList perks={tier.perks} label={`Récompenses du palier ${tier.name}`} />}

      <div style={{ marginTop: 'auto', paddingTop: 4, display: 'flex', gap: 7, flexWrap: 'wrap', alignItems: 'center' }}>
        {current && (
          <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--red-text)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <CheckIcon size={12} />
            Votre palier
          </span>
        )}
        {onChoose && (
          <button
            type="button"
            onClick={onChoose}
            aria-pressed={selected}
            aria-label={`Choisir le palier ${tier.name}, ${price} par mois${tier.popular ? ', populaire' : ''}`}
            // Secondary even when chosen: the card's red outline marks the choice, « S'abonner » is the one red CTA.
            className="ep-btn-secondary"
            style={{ flex: 1, minHeight: 44, fontSize: 12, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
          >
            {selected && <CheckIcon size={12} />}
            {selected ? 'Choisi' : 'Choisir'}
          </button>
        )}
        {owner && !confirmDelete && (
          <>
            <button type="button" onClick={owner.onEdit} aria-label={`Modifier le palier ${tier.name}`} className="ep-btn-compact ep-btn-compact--secondary" style={{ minHeight: 36 }}>
              Modifier
            </button>
            {owner.onMove && owner.index > 0 && (
              <button type="button" onClick={() => owner.onMove?.(owner.index - 1)} aria-label={`Monter le palier ${tier.name}`} className="ep-btn-compact ep-btn-compact--secondary" style={{ minHeight: 36 }}>
                <ArrowUpIcon size={12} />
              </button>
            )}
            {owner.onMove && !owner.last && (
              <button type="button" onClick={() => owner.onMove?.(owner.index + 1)} aria-label={`Descendre le palier ${tier.name}`} className="ep-btn-compact ep-btn-compact--secondary" style={{ minHeight: 36 }}>
                <ArrowUpIcon size={12} style={{ transform: 'rotate(180deg)' }} />
              </button>
            )}
            <button type="button" onClick={() => setConfirmDelete(true)} className="ep-btn-danger-outline" style={{ marginLeft: 'auto', fontSize: 12, padding: '6px 12px', minHeight: 36 }}>
              Supprimer
            </button>
          </>
        )}
        {owner && confirmDelete && (
          <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
            <p style={{ margin: 0, fontSize: 12, lineHeight: 1.5, color: 'var(--muted)' }}>
              {tier.subscriberCount > 0
                ? `${tier.subscriberCount} personne${tier.subscriberCount > 1 ? 's abonnées gardent leur' : ' abonnée garde son'} abonnement : le palier ne sera simplement plus proposé.`
                : 'Le palier ne sera plus proposé.'}
            </p>
            <div style={{ display: 'flex', gap: 7 }}>
              <button type="button" onClick={() => setConfirmDelete(false)} className="ep-btn-secondary" style={{ flex: 1, fontSize: 12, minHeight: 36 }}>
                Annuler
              </button>
              <button type="button" onClick={() => void owner.onDelete()} className="ep-btn-danger" style={{ flex: 1, fontSize: 12, minHeight: 36 }}>
                Supprimer le palier
              </button>
            </div>
          </div>
        )}
      </div>
    </article>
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
              {formatPrice(tier.priceCents)} / mois : {tier.name}
            </b>
            <span style={{ fontSize: 11, color: 'var(--muted)' }}>{title}</span>
          </div>
          <p style={{ margin: 0, fontSize: 12, lineHeight: 1.55, color: 'var(--muted)' }}>
            Le montant est prélevé chaque mois. Le paiement se fait sur la page sécurisée de notre prestataire : vos coordonnées bancaires ne passent jamais par Encre &amp; Plume.
          </p>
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
          <button type="button" onClick={() => void go()} disabled={pending} className="ep-btn-primary" style={footerBtn}>
            Continuer vers le paiement
          </button>
        </div>
      </div>
    </div>
  );
}
