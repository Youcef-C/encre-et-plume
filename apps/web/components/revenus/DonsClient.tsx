'use client';

// MR-3 « Revenus » › « Dons » (route /revenus/dons). The redesign draws no Revenus screen: this is the
// prototype's « Revenus » DONS section in the redesign tokens (flat --surface cards, 1px --line, 4px
// radius, the 2px ink rule under the list head). Four stat cards over the current calendar month
// (« Dons ce mois », « Nombre de dons », « Don moyen », the dark « Plus gros don »), then « Derniers dons »:
// halftone avatar, name, relative time, the work it went to (« Profil » for the creator's own page), the
// amount, the quoted message and « Remercier » (a composer; the API sends it as an MC-9 direct message),
// then « Merci envoyé » (neutral: the donor's gender is unknown).
// The prototype's « Anonyme » row is a deleted or hidden donor: no message, no thanks.
// Recorded deviations: the tab row holds « Dons » only until MR-5 (Aperçu, Ma page de soutien) and MR-6
// (Versements) add theirs; the header's summary line and actions are MR-5's; the eyebrow « Espace
// créateur·rice » becomes the neutral « Espace création ».
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { MESSAGE_MAX_LENGTH, type DonationItem, type DonationStats } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useSession } from '../../lib/session';
import { useFetchState, useOverride } from '../../lib/useFetchState';
import { useScrollLock } from '../../lib/useScrollLock';
import { relativeTime } from '../../lib/notifications';
import { formatEuros } from '../../lib/work';
import { ModalHeader, bodyStyle, errText, focusTrap, footerBtn, footerStyle, overlayStyle, panelStyle, sectionLabel } from '../appels/modalShell';
import { dotAvatar } from '../oeuvre/Sidebar';
import { CheckIcon } from '../icons';
import Parts from '../Parts';
import './revenus.css';

const euros = (cents: number) => `${formatEuros(cents)} €`;
const thanksFor = (d: DonationItem) => (d.message ? 'Merci beaucoup pour votre don et votre message !' : 'Merci beaucoup pour votre don !');

const STATS: { key: keyof DonationStats; label: string; money: boolean }[] = [
  { key: 'thisMonthTotalCents', label: 'Dons ce mois', money: true },
  { key: 'count', label: 'Nombre de dons', money: false },
  { key: 'averageCents', label: 'Don moyen', money: true },
  { key: 'largestCents', label: 'Plus gros don', money: true },
];

export default function DonsClient() {
  const { account, loading: sessionLoading } = useSession();
  const feed = useFetchState(() => (account ? api.getDonations() : Promise.resolve(null)), [account?.id]);
  // The next pages and the « Merci envoyé » edits layer over the fetched page; a refetch drops them.
  const [data, setData] = useOverride(feed.data);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const [thanking, setThanking] = useState<DonationItem | null>(null);

  if (sessionLoading) return <div aria-busy="true" style={{ minHeight: 300 }} />;

  if (!account) {
    return (
      <main style={{ maxWidth: 640, margin: '60px auto', padding: '0 20px', textAlign: 'center' }}>
        <h1 className="ep-page-title" style={{ marginBottom: 10 }}>
          Revenus
        </h1>
        <p style={{ color: 'var(--muted)', fontSize: 15, marginBottom: 20 }}>Connectez-vous pour consulter les dons que vous avez reçus.</p>
        <Link href="/connexion?redirect=/revenus/dons" className="ep-btn-primary" style={{ display: 'inline-block', fontSize: 13, padding: '10px 20px', textDecoration: 'none' }}>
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
      const page = await api.getDonations(cursor);
      setData((prev) => prev && { ...prev, items: [...prev.items, ...page.items], nextCursor: page.nextCursor });
    } catch {
      setMoreError(true);
    }
    setLoadingMore(false);
  }

  return (
    <main className="ep-rev">
      <header style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        <div className="ep-eyebrow" style={{ color: 'var(--red-text)' }}>
          Espace création
        </div>
        <h1 className="ep-page-title">Revenus</h1>
      </header>

      <nav aria-label="Revenus" className="ep-rev-tabs">
        <Link href="/revenus/dons" aria-current="page" className="ep-rev-tab">
          Dons
        </Link>
      </nav>

      {feed.state === 'error' ? (
        <div role="alert" style={{ background: 'var(--surface)', borderRadius: 4, padding: '28px 16px', textAlign: 'center' }}>
          <p style={{ color: 'var(--red-text)', fontSize: 13, fontWeight: 700, margin: '0 0 12px' }}>Impossible de charger les dons.</p>
          <button type="button" onClick={feed.retry} className="ep-btn-primary">
            Réessayer
          </button>
        </div>
      ) : !data ? (
        <div role="status" aria-label="Chargement des dons…" className="ep-rev-stats">
          {STATS.map((s) => (
            <div key={s.key} aria-hidden="true" className="ep-skeleton-delayed" style={{ height: 88, borderRadius: 4, background: 'var(--chip)', opacity: 0.5 }} />
          ))}
        </div>
      ) : (
        <>
          <ul aria-label="Dons du mois" className="ep-rev-stats">
            {STATS.map((s, i) => {
              const dark = i === STATS.length - 1;
              return (
                <li key={s.key} aria-labelledby={`ep-rev-stat-${s.key}`} className={`ep-rev-stat${dark ? ' ep-rev-stat--dark' : ''}`}>
                  <div id={`ep-rev-stat-${s.key}`} className="ep-rev-stat-label">
                    {s.label}
                  </div>
                  <div className="ep-rev-stat-value">{s.money ? euros(data.stats[s.key]) : data.stats[s.key]}</div>
                </li>
              );
            })}
          </ul>

          <section aria-labelledby="ep-rev-recent" className="ep-rev-card">
            <div className="ep-rev-card-head">
              <h2 id="ep-rev-recent" style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 18, textTransform: 'uppercase', margin: 0 }}>
                Derniers dons
              </h2>
              <span style={{ marginLeft: 'auto', fontSize: 12, fontWeight: 700, color: 'var(--muted2)' }}>Pourboires &amp; soutiens ponctuels</span>
            </div>
            {items.length === 0 ? (
              <p style={{ margin: 0, padding: '30px 18px', textAlign: 'center', fontSize: 14, color: 'var(--muted)' }}>Aucun don pour l&apos;instant</p>
            ) : (
              <ul aria-labelledby="ep-rev-recent" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {items.map((d) => (
                  <DonationRow key={d.id} donation={d} onThank={() => setThanking(d)} />
                ))}
              </ul>
            )}
            {cursor && (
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
        </>
      )}

      {thanking?.donor && (
        <ThankDialog
          donation={thanking}
          donorName={thanking.donor.displayName}
          onClose={() => setThanking(null)}
          onThanked={(d) => {
            setData((prev) => prev && { ...prev, items: prev.items.map((x) => (x.id === d.id ? d : x)) });
            setThanking(null);
          }}
        />
      )}
    </main>
  );
}

function DonationRow({ donation: d, onThank }: { donation: DonationItem; onThank: () => void }) {
  const name = d.donor?.displayName ?? 'Anonyme';
  return (
    <li tabIndex={0} className="ep-rev-row">
      <span aria-hidden="true" style={dotAvatar(40, d.donor?.avatar ?? null)} />
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
          <Parts lead items={[name, relativeTime(d.paidAt), d.scopeTitle ?? 'Profil']} style={{ fontSize: 14, minWidth: 0 }} />
          <span style={{ marginLeft: 'auto', fontFamily: 'var(--font-display)', fontSize: 22, color: 'var(--red-text)', whiteSpace: 'nowrap' }}>{euros(d.amountCents)}</span>
        </div>
        {d.message && <div style={{ fontSize: 13, lineHeight: 1.5, overflowWrap: 'anywhere' }}>«&nbsp;{d.message}&nbsp;»</div>}
        {d.donor &&
          (d.thankedAt ? (
            <span style={{ marginTop: 6, fontSize: 12, fontWeight: 700, color: 'var(--green-text)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <CheckIcon size={12} />
              Merci envoyé
            </span>
          ) : (
            <button
              type="button"
              onClick={onThank}
              aria-label={`Remercier ${name}`}
              className="ep-btn-compact ep-btn-compact--secondary"
              style={{ alignSelf: 'flex-start', marginTop: 6, minHeight: 44 }}
            >
              Remercier
            </button>
          ))}
      </div>
    </li>
  );
}

function ThankDialog({
  donation,
  donorName,
  onClose,
  onThanked,
}: {
  donation: DonationItem;
  donorName: string;
  onClose: () => void;
  onThanked: (d: DonationItem) => void;
}) {
  useScrollLock();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [text, setText] = useState(thanksFor(donation));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => dialogRef.current?.focus(), []);

  async function send() {
    if (!text.trim()) return setError('Écrivez votre message de remerciement.');
    setPending(true);
    setError(null);
    try {
      onThanked(await api.thankDonation(donation.id, text.trim()));
    } catch (e) {
      setError(apiErrorMessage(e, "Le message n'a pas pu être envoyé. Réessayez."));
      setPending(false);
    }
  }

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ep-thank-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => (e.key === 'Escape' ? onClose() : focusTrap(e, dialogRef))}
        style={{ ...panelStyle(400), outline: 'none' }}
      >
        <ModalHeader id="ep-thank-title" title={`Remercier ${donorName}`} onClose={onClose} />
        <form
          id="ep-thank-form"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          style={bodyStyle}
        >
          <p style={{ margin: 0, fontSize: 12, lineHeight: 1.5, color: 'var(--muted)' }}>
            Un don de {euros(donation.amountCents)}. Votre message arrive dans sa messagerie.
          </p>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={sectionLabel}>Votre message</span>
            <textarea className="ep-input" rows={4} value={text} maxLength={MESSAGE_MAX_LENGTH} onChange={(e) => setText(e.target.value)} style={{ resize: 'vertical', lineHeight: 1.5 }} />
          </label>
          {error && (
            <p role="alert" style={errText}>
              {error}
            </p>
          )}
        </form>
        <div style={footerStyle}>
          <button type="button" onClick={onClose} className="ep-btn-secondary" style={{ ...footerBtn, minHeight: 44 }}>
            Annuler
          </button>
          <button type="submit" form="ep-thank-form" disabled={pending} className="ep-btn-primary" style={{ ...footerBtn, minHeight: 44 }}>
            Envoyer
          </button>
        </div>
      </div>
    </div>
  );
}
