'use client';

// MR-4 « Mes abonnements » (route /mes-abonnements): the supporter's monthly subscriptions. Neither the
// redesign nor the prototype draws this screen (the prototype only shows the supporter cancel), so it
// takes the nearest redesign pattern, the « Revenus » list (flat --surface card, 1px --line rows, 2px ink
// rule under the head): what it supports, the tier, « € / mois », « Depuis », when it renews or ends, and
// the actions the story names: « Changer de palier » (the scope's tiers as the chooser's option cards) and
// « Annuler l'abonnement » (two steps: outline, then the red confirm in a dialog saying access runs to the
// period end). A cancelled subscription still running can be resumed; an ended one offers to subscribe
// again. A tier change is priced BEFORE the supporter commits (C. conso L221-5 / L221-14): the preview's
// amount is on the confirm button (« Payer 4,50 € et changer de palier »); a downgrade waits for the period
// end (« Palier X à partir du … », cancellable); a payment the bank wants confirmed (DSP2) goes to its page.
// Live wiring: GET /me/subscriptions, GET …/tier-change, PATCH /subscriptions/:id, POST …/cancel, …/resume.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { MySubscriptionItem, SupportTierDto, SupportTiersResponse, TierChangePreview } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useSession } from '../../lib/session';
import { useFetchState, useOverride } from '../../lib/useFetchState';
import { useScrollLock } from '../../lib/useScrollLock';
import { formatCentsAmount, formatEuros } from '../../lib/work';
import { formatPublishedDate as longDate } from '../../lib/illustration';
import { ModalHeader, bodyStyle, errText, focusTrap, footerBtn, footerStyle, overlayStyle, panelStyle } from '../appels/modalShell';
import { dotAvatar } from '../oeuvre/Sidebar';
import { TierOption } from '../soutien/TierCard';
import Parts from '../Parts';
import '../revenus/revenus.css';

const euros = (cents: number) => `${formatEuros(cents)} €`;
const amount = (cents: number) => `${formatCentsAmount(cents)} €`;
const ended = (s: MySubscriptionItem) => s.status === 'cancelled' && (!s.currentPeriodEnd || new Date(s.currentPeriodEnd).getTime() <= Date.now());
const note: React.CSSProperties = { margin: 0, fontSize: 12, lineHeight: 1.55, color: 'var(--muted)' };
const rowBtn: React.CSSProperties = { fontSize: 12, padding: '8px 14px', minHeight: 44 };
const badge = (tone: 'muted' | 'red'): React.CSSProperties => ({
  fontSize: 11,
  fontWeight: 700,
  borderRadius: 4,
  padding: '2px 8px',
  border: `1px solid ${tone === 'red' ? 'var(--red)' : 'var(--line)'}`,
  color: tone === 'red' ? 'var(--red-text)' : 'var(--muted)',
  whiteSpace: 'nowrap',
});

export default function MesAbonnementsClient({ palier }: { /** ?palier=ok|annule: back from a payment confirmation. */ palier?: string } = {}) {
  const { account, loading: sessionLoading } = useSession();
  const feed = useFetchState(() => (account ? api.getMySubscriptions() : Promise.resolve(null)), [account?.id]);
  // The next pages and the row edits layer over the fetched page; a refetch drops them.
  const [data, setData] = useOverride(feed.data);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const [cancelling, setCancelling] = useState<MySubscriptionItem | null>(null);
  const [changing, setChanging] = useState<MySubscriptionItem | null>(null);

  if (sessionLoading) return <div aria-busy="true" style={{ minHeight: 300 }} />;

  if (!account) {
    return (
      <main style={{ maxWidth: 640, margin: '60px auto', padding: '0 20px', textAlign: 'center' }}>
        <h1 className="ep-page-title" style={{ marginBottom: 10 }}>
          Mes abonnements
        </h1>
        <p style={{ color: 'var(--muted)', fontSize: 15, marginBottom: 20 }}>Connectez-vous pour gérer vos abonnements.</p>
        <Link href="/connexion?redirect=/mes-abonnements" className="ep-btn-primary" style={{ display: 'inline-block', fontSize: 13, padding: '10px 20px', textDecoration: 'none' }}>
          Se connecter
        </Link>
      </main>
    );
  }

  const items = data?.items ?? [];
  const cursor = data?.nextCursor ?? null;
  const replace = (item: MySubscriptionItem) => setData((prev) => prev && { ...prev, items: prev.items.map((x) => (x.id === item.id ? item : x)) });

  async function loadMore() {
    if (!cursor) return;
    setLoadingMore(true);
    setMoreError(false);
    try {
      const next = await api.getMySubscriptions(cursor);
      setData((prev) => prev && { items: [...prev.items, ...next.items], nextCursor: next.nextCursor });
    } catch {
      setMoreError(true);
    }
    setLoadingMore(false);
  }

  return (
    <main className="ep-rev">
      <header style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        <h1 className="ep-page-title">Mes abonnements</h1>
        <p style={{ margin: 0, fontSize: 14, color: 'var(--muted)' }}>Les œuvres et les artistes que vous soutenez chaque mois.</p>
      </header>

      {(palier === 'ok' || palier === 'annule') && (
        <p role="status" style={{ background: 'var(--surface)', borderRadius: 4, padding: '13px 17px', margin: 0, fontSize: 13, fontWeight: 700 }}>
          {palier === 'ok'
            ? "Paiement confirmé : votre nouveau palier s'affiche dès sa prise en compte."
            : 'Paiement annulé : votre palier ne change pas.'}
        </p>
      )}

      {feed.state === 'error' ? (
        <div role="alert" style={{ background: 'var(--surface)', borderRadius: 4, padding: '28px 16px', textAlign: 'center' }}>
          <p style={{ color: 'var(--red-text)', fontSize: 13, fontWeight: 700, margin: '0 0 12px' }}>Impossible de charger vos abonnements.</p>
          <button type="button" onClick={feed.retry} className="ep-btn-primary">
            Réessayer
          </button>
        </div>
      ) : !data ? (
        <div role="status" aria-label="Chargement des abonnements…" className="ep-rev-card">
          {[0, 1].map((i) => (
            <div key={i} aria-hidden="true" className="ep-skeleton-delayed" style={{ height: 96, borderBottom: '1px solid var(--line)', background: 'var(--chip)', opacity: 0.5 }} />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="ep-rev-card" style={{ padding: '30px 18px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
          <p style={{ margin: 0, fontSize: 14, color: 'var(--muted)' }}>Vous ne soutenez personne pour l&apos;instant</p>
          <Link href="/decouvrir" className="ep-btn-secondary" style={{ ...rowBtn, display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>
            Découvrir des œuvres
          </Link>
        </div>
      ) : (
        <section aria-labelledby="ep-subs-list" className="ep-rev-card">
          <div className="ep-rev-card-head">
            <h2 id="ep-subs-list" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 18, textTransform: 'uppercase', margin: 0 }}>
              Abonnements
            </h2>
            <span style={{ marginLeft: 'auto', fontSize: 12, fontWeight: 700, color: 'var(--muted2)' }}>Prélevés chaque mois</span>
          </div>
          <ul aria-labelledby="ep-subs-list" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {items.map((s) => (
              <SubscriptionRow key={s.id} sub={s} onCancel={() => setCancelling(s)} onChange={() => setChanging(s)} onUpdated={replace} />
            ))}
          </ul>
          {cursor && (
            <div style={{ padding: '12px 18px', borderTop: '1px solid var(--line)', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <button type="button" onClick={() => void loadMore()} disabled={loadingMore} className="ep-btn-secondary" style={rowBtn}>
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

      {cancelling && (
        <CancelDialog
          sub={cancelling}
          onClose={() => setCancelling(null)}
          onDone={(item) => {
            replace(item);
            setCancelling(null);
          }}
        />
      )}
      {changing && (
        <ChangeTierDialog
          sub={changing}
          onClose={() => setChanging(null)}
          onDone={(item) => {
            replace(item);
            setChanging(null);
          }}
        />
      )}
    </main>
  );
}

function SubscriptionRow({
  sub,
  onCancel,
  onChange,
  onUpdated,
}: {
  sub: MySubscriptionItem;
  onCancel: () => void;
  onChange: () => void;
  onUpdated: (item: MySubscriptionItem) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const over = ended(sub);
  const until = sub.currentPeriodEnd ? longDate(sub.currentPeriodEnd) : '';
  // The paid period ended and the renewal is on its way (the provider charges shortly after the end).
  const renewing = sub.status === 'active' && (!sub.currentPeriodEnd || new Date(sub.currentPeriodEnd).getTime() <= Date.now());

  async function resume() {
    setPending(true);
    setError(null);
    try {
      onUpdated(await api.resumeSubscription(sub.id));
    } catch (e) {
      setError(apiErrorMessage(e, "L'abonnement n'a pas pu reprendre. Réessayez."));
    }
    setPending(false);
  }

  const cover: React.CSSProperties =
    sub.scope === 'profile'
      ? dotAvatar(44, sub.avatar)
      : { width: 44, height: 44, flex: 'none', borderRadius: 4, border: '1px solid var(--line)', background: 'var(--hatch-fill)' };

  return (
    <li aria-label={sub.scopeTitle} className="ep-rev-row">
      <span aria-hidden="true" style={cover} />
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
          {sub.scopePath ? (
            <Link href={sub.scopePath} style={{ fontSize: 15, fontWeight: 700, color: 'var(--ink)', overflowWrap: 'anywhere' }}>
              {sub.scopeTitle}
            </Link>
          ) : (
            <b style={{ fontSize: 15 }}>{sub.scopeTitle}</b>
          )}
          {sub.status === 'cancelled' && !over && <span style={badge('muted')}>Annulé</span>}
          {sub.status === 'past_due' && <span style={badge('red')}>Paiement refusé</span>}
          <span style={{ marginLeft: 'auto', fontFamily: 'var(--font-display)', fontSize: 20, whiteSpace: 'nowrap', color: over ? 'var(--muted)' : 'var(--ink)' }}>
            {euros(sub.tier.priceCents)} / mois
          </span>
        </div>
        <Parts items={[sub.tier.name, sub.startedAt ? `Depuis le ${longDate(sub.startedAt)}` : null]} style={{ fontSize: 13 }} />
        <p style={{ ...note, color: sub.status === 'past_due' ? 'var(--red-text)' : 'var(--muted)' }}>
          {sub.status === 'active'
            ? renewing
              ? 'Renouvellement en cours'
              : `Prochain prélèvement le ${until}`
            : sub.status === 'past_due'
              ? "Le dernier prélèvement n'est pas passé : votre banque l'a refusé. Le prestataire réessaie dans les prochains jours ; vous pouvez aussi annuler."
              : over
                ? `Terminé le ${until}`
                : `Accès jusqu'au ${until}, sans nouveau prélèvement`}
        </p>
        {sub.status === 'active' && sub.nextTier && !renewing && (
          <p style={{ ...note, color: 'var(--ink)', fontWeight: 700 }}>{`Palier ${sub.nextTier.name} à partir du ${until}`}</p>
        )}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
          {sub.status === 'active' && (
            <button type="button" onClick={onChange} className="ep-btn-secondary" style={rowBtn}>
              Changer de palier
            </button>
          )}
          {(sub.status === 'active' || sub.status === 'past_due') && (
            <button type="button" onClick={onCancel} className="ep-btn-danger-outline" style={rowBtn}>
              Annuler l&apos;abonnement
            </button>
          )}
          {sub.status === 'cancelled' && !over && (
            <button type="button" onClick={() => void resume()} disabled={pending} className="ep-btn-secondary" style={rowBtn}>
              Reprendre l&apos;abonnement
            </button>
          )}
          {over && sub.scopePath && (
            <Link href={sub.scopePath} className="ep-btn-secondary" style={{ ...rowBtn, display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>
              Se réabonner
            </Link>
          )}
        </div>
        {error && (
          <p role="alert" style={{ ...errText, margin: 0 }}>
            {error}
          </p>
        )}
      </div>
    </li>
  );
}

/** The dialog shell of every MR-4 confirmation (the redesign's modal: header, body, equal-width footer). */
function Dialog({ id, title, onClose, children, footer }: { id: string; title: string; onClose: () => void; children: React.ReactNode; footer: React.ReactNode }) {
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
        style={{ ...panelStyle(400), outline: 'none' }}
      >
        <ModalHeader id={id} title={title} onClose={onClose} />
        <div style={bodyStyle}>{children}</div>
        <div style={footerStyle}>{footer}</div>
      </div>
    </div>
  );
}

function CancelDialog({ sub, onClose, onDone }: { sub: MySubscriptionItem; onClose: () => void; onDone: (item: MySubscriptionItem) => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const until = sub.currentPeriodEnd ? longDate(sub.currentPeriodEnd) : '';

  async function confirm() {
    setPending(true);
    setError(null);
    try {
      onDone(await api.cancelSubscription(sub.id));
    } catch (e) {
      setError(apiErrorMessage(e, "L'abonnement n'a pas pu être annulé. Réessayez."));
      setPending(false);
    }
  }

  return (
    <Dialog
      id="ep-sub-cancel-title"
      title="Annuler l'abonnement"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className="ep-btn-secondary" style={{ ...footerBtn, minHeight: 44 }}>
            Garder mon abonnement
          </button>
          <button type="button" onClick={() => void confirm()} disabled={pending} className="ep-btn-danger" style={{ ...footerBtn, minHeight: 44 }}>
            Confirmer l&apos;annulation
          </button>
        </>
      }
    >
      <p style={{ margin: 0, fontSize: 13 }}>
        <b>{sub.scopeTitle}</b> : palier {sub.tier.name}, {euros(sub.tier.priceCents)} par mois.
      </p>
      <p style={note}>
        {sub.status === 'past_due'
          ? "Le dernier prélèvement n'étant pas passé, l'abonnement s'arrête tout de suite et le prestataire cesse de réessayer."
          : sub.scope === 'project'
            ? `Vos récompenses et l'accès aux chapitres réservés restent actifs jusqu'au ${until}.`
            : `Vos récompenses restent actives jusqu'au ${until}.`}{' '}
        Aucun nouveau prélèvement ne sera fait, et rien n&apos;est remboursé.
      </p>
      {error && (
        <p role="alert" style={errText}>
          {error}
        </p>
      )}
    </Dialog>
  );
}

function ChangeTierDialog({ sub, onClose, onDone }: { sub: MySubscriptionItem; onClose: () => void; onDone: (item: MySubscriptionItem) => void }) {
  const [page, setPage] = useState<SupportTiersResponse | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [preview, setPreview] = useState<TierChangePreview | null>(null);
  const [pending, setPending] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bumped when the server says the amount moved since the preview: the preview is fetched again.
  const [revision, setRevision] = useState(0);
  const until = sub.currentPeriodEnd ? longDate(sub.currentPeriodEnd) : '';

  useEffect(() => {
    let live = true;
    api
      .getSupportTiers(sub.scope, sub.scopeId)
      .then((p) => live && setPage(p))
      .catch((e) => live && setError(apiErrorMessage(e, 'Impossible de charger les paliers.')));
    return () => {
      live = false;
    };
  }, [sub.scope, sub.scopeId]);

  // The price BEFORE any commitment: each choice is priced by the server (the provider's own computation).
  useEffect(() => {
    if (!selected) return;
    let live = true;
    setPreview(null);
    api
      .previewTierChange(sub.id, selected)
      .then((p) => live && setPreview(p))
      .catch((e) => live && setError(apiErrorMessage(e, 'Le montant ne peut pas être calculé. Réessayez.')));
    return () => {
      live = false;
    };
  }, [sub.id, selected, revision]);

  function choose(tierId: string) {
    setError(null);
    setSelected(tierId);
  }

  // While a downgrade is scheduled: keep the current tier (cancels it) or pick another lower one; an
  // upgrade waits until the current tier is kept (the server says so too).
  const choices: SupportTierDto[] = (page?.tiers ?? []).filter((t) => !sub.nextTier || (t.priceCents <= sub.tier.priceCents && t.id !== sub.nextTier.id));

  async function confirm() {
    if (!preview || !selected) return;
    setPending(true);
    setError(null);
    try {
      // The amount and price shown go back with the request: the server refuses (409) if they moved.
      const res = await api.changeSubscriptionTier(sub.id, {
        tierId: selected,
        prorationDate: preview.prorationDate,
        expectedAmountCents: preview.amountDueCents,
        expectedPriceCents: preview.tier.priceCents,
      });
      if (res.confirmUrl) {
        setRedirecting(true);
        window.location.assign(res.confirmUrl);
        return;
      }
      onDone(res.subscription);
    } catch (e) {
      setError(apiErrorMessage(e, "Le palier n'a pas pu changer. Réessayez."));
      setPending(false);
      // The amount moved since the preview (or it expired): show the new one before anything else.
      if ((e as { statusCode?: number })?.statusCode === 409) setRevision((n) => n + 1);
    }
  }

  const cta = !preview
    ? 'Valider le changement'
    : preview.when === 'now'
      ? `Payer ${amount(preview.amountDueCents)} et changer de palier`
      : preview.when === 'renewal'
        ? `Changer de palier le ${until}`
        : `Garder le palier ${sub.tier.name}`;

  return (
    <Dialog
      id="ep-sub-change-title"
      title="Changer de palier"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className="ep-btn-secondary" style={{ ...footerBtn, minHeight: 44 }}>
            Annuler
          </button>
          <button type="button" onClick={() => void confirm()} disabled={pending || !preview} className="ep-btn-primary" style={{ ...footerBtn, minHeight: 44 }}>
            {cta}
          </button>
        </>
      }
    >
      <p style={{ ...note, color: 'var(--ink)' }}>
        <b>{sub.scopeTitle}</b>
      </p>
      {sub.nextTier && <p style={{ ...note, color: 'var(--ink)' }}>{`Passage au palier ${sub.nextTier.name} prévu le ${until}.`}</p>}
      {!page && !error && (
        <p role="status" style={note}>
          Chargement des paliers…
        </p>
      )}
      {page && (
        <div role="group" aria-label="Paliers" style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
          {choices.map((t) =>
            t.id === sub.tier.id && !sub.nextTier ? (
              <div key={t.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <TierOption tier={t} selected={false} />
                <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted2)' }}>Votre palier</span>
              </div>
            ) : (
              <TierOption key={t.id} tier={t} selected={selected === t.id} onSelect={() => choose(t.id)} />
            ),
          )}
        </div>
      )}
      {sub.nextTier && <p style={note}>Pour monter de palier, gardez d&apos;abord votre palier actuel.</p>}
      {preview && (
        <p style={note}>
          {preview.when === 'now'
            ? `${amount(preview.amountDueCents)} pour la période en cours, prélevés maintenant : la différence de prix jusqu'au ${until}, au prorata. Le prochain prélèvement sera de ${euros(preview.tier.priceCents)}.`
            : preview.when === 'renewal'
              ? `Vous gardez le palier ${sub.tier.name} et ses récompenses jusqu'au ${until}. Rien n'est prélevé maintenant ; à partir du ${until} : palier ${preview.tier.name}, ${euros(preview.tier.priceCents)} par mois.`
              : `Le passage prévu est annulé : vous gardez le palier ${sub.tier.name}, ${euros(sub.tier.priceCents)} par mois.`}
        </p>
      )}
      {redirecting && (
        <p role="status" style={{ ...note, color: 'var(--ink)', fontWeight: 700 }}>
          Votre banque demande une confirmation du paiement : redirection vers sa page…
        </p>
      )}
      {error && (
        <p role="alert" style={errText}>
          {error}
        </p>
      )}
    </Dialog>
  );
}
