'use client';

// MR-1 — the redesign's « Soutenir » chooser (Plateforme - Ecrans, ŒUVRE « Menus & modales », Bouton
// « Soutenir »): Anton tracked title « Soutenir <titre> » + close, one option card per tier (« 3 € / mois »
// and the tier name, a perk line, the chosen one on --red-soft), then Annuler / Soutenir. Opened by the
// work hero, the aside « 3 € / mois » and the reader paywall. Real wiring: GET /support/tiers, then
// POST /subscriptions and the provider's payment page (the return lands on /soutenir/oeuvre/<slug>).
// MR-3: the drawn third option « Soutien libre » (a one-off donation, POST /donations); choosing it opens the
// amount + message fields (DonationFields.tsx). An active supporter can still give once; the owner cannot.
// Left out on purpose: the « 70 % va au groupe… » line (the platform's cut is not decided; MR-5/MR-6 own it).
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAuthGate } from '../../lib/useAuthGate';
import Link from 'next/link';
import type { SupportTiersResponse } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useSession } from '../../lib/session';
import { useScrollLock } from '../../lib/useScrollLock';
import { ModalHeader, errText, focusTrap, footerBtn, overlayStyle, panelStyle } from '../appels/modalShell';
import { TierOption, tierPrice } from './TierCard';
import WithdrawalWaiver from './WithdrawalWaiver';
import { DonationFields, LibreOption, parseDonation } from './DonationFields';

/** The « Soutien libre » choice, next to the tier ids. */
const LIBRE = 'libre';

const note: React.CSSProperties = { margin: 0, fontSize: 12, lineHeight: 1.5, color: 'var(--muted)' };

export default function SupportChooser({
  work,
  onClose,
}: {
  work: { id: string; slug: string; title: string };
  onClose: () => void;
}) {
  useScrollLock();
  const { account } = useSession();
  const gate = useAuthGate(account);
  const dialogRef = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<SupportTiersResponse | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only a refused amount flags the field; a payment error is not the amount's fault.
  const [amountInvalid, setAmountInvalid] = useState(false);

  useEffect(() => dialogRef.current?.focus(), []);
  useEffect(() => {
    let live = true;
    api
      .getSupportTiers('project', work.id)
      .then((p) => {
        if (!live) return;
        setPage(p);
        // The highlighted tier is chosen by default, like the drawn chooser; « Soutien libre » when no
        // tier can be chosen (none offered, or already subscribed).
        const subscribed = !!p.mySubscription && p.mySubscription.status !== 'pending';
        const tier = subscribed ? undefined : (p.tiers.find((t) => t.popular) ?? p.tiers[0]);
        setSelected(tier?.id ?? (p.acceptsDonations && !p.canEdit ? LIBRE : null));
      })
      .catch(() => live && setLoadError(true));
    return () => {
      live = false;
    };
  }, [work.id]);

  // MR-4: held = renewing, failing, or cancelled while its paid period runs; managed in « Mes abonnements ».
  const mine = page?.mySubscription;
  const held = !!mine && mine.status !== 'pending';
  const active = held ? page?.tiers.find((t) => t.id === mine?.tierId) : undefined;
  const tiersOpen = !!page && !page.canEdit && !held && page.tiers.length > 0;
  const libreOpen = !!page && !page.canEdit && page.acceptsDonations;
  const canChoose = tiersOpen || libreOpen;
  const libre = selected === LIBRE;
  // MR-7: a tier gives access at once: the waiver comes first (a visitor signs in first, nothing is bought yet).
  const [waived, setWaived] = useState(false);
  const needsWaiver = !!account && !!selected && !libre;

  const soutenir = () => {
    if (selected) gate(() => void soutenirNow());
  };
  async function soutenirNow() {
    if (!selected) return;
    const don = libre ? parseDonation(amount) : null;
    setAmountInvalid(!!don && 'error' in don);
    if (don && 'error' in don) {
      setError(don.error);
      return;
    }
    setPending(true);
    setError(null);
    try {
      const { checkoutUrl } = don
        ? await api.createDonation({ scope: 'project', scopeId: work.id, amountCents: don.cents, message: message.trim() || undefined })
        : await api.createSubscription({ scope: 'project', scopeId: work.id, tierId: selected, withdrawalWaiver: true });
      window.location.assign(checkoutUrl);
    } catch (e) {
      setError(apiErrorMessage(e, "Le paiement n'a pas pu démarrer. Réessayez."));
      setPending(false);
    }
  }

  // Portalled out of the opener (the reader paywall, a card) so no ancestor clips it; into the fullscreen
  // element when there is one (the reader's « Plein écran » stage), else <body>: anything outside the
  // fullscreen element is not painted, the dialog would be invisible with the focus inside it.
  return createPortal(
    <div style={overlayStyle} onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ep-chooser-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => (e.key === 'Escape' ? onClose() : focusTrap(e, dialogRef))}
        style={{ ...panelStyle(300), outline: 'none', color: 'var(--ink)' }}
      >
        <ModalHeader id="ep-chooser-title" title={`Soutenir ${work.title}`} onClose={onClose} />
        <div style={{ padding: '13px 14px', display: 'flex', flexDirection: 'column', gap: 11, overflowY: 'auto' }}>
          {loadError ? (
            <p role="alert" style={errText}>
              Impossible de charger les paliers.
            </p>
          ) : !page ? (
            <p role="status" style={note}>
              Chargement des paliers…
            </p>
          ) : page.tiers.length === 0 ? (
            <p style={note}>Aucun palier proposé pour l&apos;instant.</p>
          ) : active ? (
            <>
              {/* « Suspendu » for a failed renewal only (past_due, access over), never a renewal in flight. */}
              {mine?.status !== 'past_due' || mine.access ? (
                <p style={note}>
                  Vous soutenez cette œuvre : palier <b style={{ color: 'var(--ink)' }}>{active.name}</b>, {tierPrice(active.priceCents)} par mois.
                </p>
              ) : (
                <p style={note}>Le dernier paiement de votre abonnement n&apos;est pas passé : l&apos;accès est suspendu.</p>
              )}
              <Link href="/mes-abonnements" style={{ ...note, fontWeight: 700, color: 'var(--ink)' }}>
                Gérer mon abonnement
              </Link>
            </>
          ) : null}

          {page && ((page.tiers.length > 0 && !held) || libreOpen) && (
            <div role="group" aria-label="Paliers" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              {!held &&
                page.tiers.map((t) => (
                  <TierOption key={t.id} tier={t} selected={tiersOpen && selected === t.id} onSelect={tiersOpen ? () => setSelected(t.id) : undefined} />
                ))}
              {libreOpen && <LibreOption selected={libre} onSelect={() => setSelected(LIBRE)} />}
            </div>
          )}

          {libre && <DonationFields amount={amount} message={message} onAmount={setAmount} onMessage={setMessage} invalid={amountInvalid} />}

          {canChoose && needsWaiver && <WithdrawalWaiver checked={waived} onChange={setWaived} />}

          {page?.canEdit && (
            <Link href={`/soutenir/oeuvre/${work.slug}`} style={{ ...note, fontWeight: 700, color: 'var(--ink)' }}>
              Gérer les paliers
            </Link>
          )}

          {error && (
            <p role="alert" style={errText}>
              {error}
            </p>
          )}

          <div style={{ display: 'flex', gap: 7 }}>
            <button type="button" onClick={onClose} className="ep-btn-secondary" style={footerBtn}>
              Annuler
            </button>
            {canChoose && (
              <button type="button" onClick={() => void soutenir()} aria-busy={gate.pending || undefined} disabled={pending || !selected || (needsWaiver && !waived)} className="ep-btn-primary" style={footerBtn}>
                Soutenir
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.fullscreenElement ?? document.body,
  );
}
