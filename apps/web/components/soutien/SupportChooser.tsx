'use client';

// MR-1 — the redesign's « Soutenir » chooser (Plateforme - Ecrans, ŒUVRE « Menus & modales », Bouton
// « Soutenir »): Anton tracked title « Soutenir <titre> » + close, one option card per tier (« 3 € / mois »
// and the tier name, a perk line, the chosen one on --red-soft), then Annuler / Soutenir. Opened by the
// work hero, the aside « 3 € / mois » and the reader paywall. Real wiring: GET /support/tiers, then
// POST /subscriptions and the provider's payment page (the return lands on /soutenir/oeuvre/<slug>).
// Left out on purpose: the drawn « Soutien libre » option (one-off support is MR-3) and the
// « 70 % va au groupe… » line (the platform's cut is not decided; MR-5/MR-6 own it).
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { SupportTiersResponse } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useSession } from '../../lib/session';
import { useScrollLock } from '../../lib/useScrollLock';
import { ModalHeader, errText, focusTrap, footerBtn, overlayStyle, panelStyle } from '../appels/modalShell';
import { TierOption, tierPrice } from './TierCard';

const note: React.CSSProperties = { margin: 0, fontSize: 12, lineHeight: 1.5, color: 'var(--muted)' };

export default function SupportChooser({
  work,
  onClose,
}: {
  work: { id: string; slug: string; title: string };
  onClose: () => void;
}) {
  useScrollLock();
  const router = useRouter();
  const { account } = useSession();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<SupportTiersResponse | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => dialogRef.current?.focus(), []);
  useEffect(() => {
    let live = true;
    api
      .getSupportTiers('project', work.id)
      .then((p) => {
        if (!live) return;
        setPage(p);
        // The highlighted tier is chosen by default, like the drawn chooser.
        setSelected((p.tiers.find((t) => t.popular) ?? p.tiers[0])?.id ?? null);
      })
      .catch(() => live && setLoadError(true));
    return () => {
      live = false;
    };
  }, [work.id]);

  const active = page?.mySubscription?.status === 'active' ? page.tiers.find((t) => t.id === page.mySubscription?.tierId) : undefined;
  const canChoose = !!page && !page.canEdit && !active && page.tiers.length > 0;

  async function soutenir() {
    if (!selected) return;
    if (!account) {
      router.push(`/connexion?redirect=${encodeURIComponent(`/oeuvre/${work.slug}`)}`);
      return;
    }
    setPending(true);
    setError(null);
    try {
      const { checkoutUrl } = await api.createSubscription({ scope: 'project', scopeId: work.id, tierId: selected });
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
            <p style={note}>
              Vous soutenez cette œuvre : palier <b style={{ color: 'var(--ink)' }}>{active.name}</b>, {tierPrice(active.priceCents)} par mois.
            </p>
          ) : null}

          {page && page.tiers.length > 0 && !active && (
            <div role="group" aria-label="Paliers" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              {page.tiers.map((t) => (
                <TierOption key={t.id} tier={t} selected={canChoose && selected === t.id} onSelect={canChoose ? () => setSelected(t.id) : undefined} />
              ))}
            </div>
          )}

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
              <button type="button" onClick={() => void soutenir()} disabled={pending || !selected} className="ep-btn-primary" style={footerBtn}>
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
