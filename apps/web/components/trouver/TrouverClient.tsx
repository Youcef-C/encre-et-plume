'use client';

// MC-1 — "Trouver un·e partenaire" (route /trouver). Replica of the redesign P4 frame: title + live
// profile count, the filter row ("Je cherche :" role chips, Genres / Localisation multi-selects,
// Dispo select, "Tout effacer"), a 3-col partner grid fed by GET /partners, and a 256px aside with
// the MC-2 Suggestions ink card above the "Appels à projets" panel (GET /calls). Filters auto-apply
// (no "Appliquer" button — project rule). Infinite scroll appends the next page.
import { useState } from 'react';
import Link from 'next/link';
import {
  GENRES,
  CONTINENTS,
  COUNTRY_CODES,
  PARTNER_REGIONS,
  PARTNER_AVAILABILITIES,
  countryLabelFr,
  type CreatorRole,
  type PartnerAvailability,
  type PartnerCard as PartnerCardData,
  type CallPreview,
  type PartnersResponse,
} from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import * as api from '../../lib/api';
import { useInfiniteScroll } from '../../lib/useInfiniteScroll';
import { ROLE_LABEL } from '../../lib/calls';
import { useFetchState, useOverride } from '../../lib/useFetchState';
import OnBrandSelect from '../form/OnBrandSelect';
import OnBrandMultiSelect from '../form/OnBrandMultiSelect';
import PartnerCard from './PartnerCard';
import CallsPreview from './CallsPreview';
import SuggestionsAside from './SuggestionsAside';
import InviteModal, { type InviteRecipient } from '../collab/InviteModal';
import { toggleChip } from '../appels/modalShell';
import './trouver.css';

// Genres = F-20 vocabulary (value = id). Localisation = the round-2 hierarchical facet: continents
// (French name token), countries (ISO alpha-2 value, French label), and the 18 French régions.
const GENRE_OPTIONS = GENRES.map((g) => ({ value: g.id, label: g.fr }));
const LOCATION_OPTIONS = [
  { group: 'Continents', options: CONTINENTS.map((c) => ({ value: c.fr, label: c.fr })) },
  {
    group: 'Pays',
    options: [...COUNTRY_CODES]
      .map((code) => ({ value: code, label: countryLabelFr(code) }))
      .sort((a, b) => a.label.localeCompare(b.label, 'fr')),
  },
  { group: 'Régions françaises', options: PARTNER_REGIONS.map((r) => ({ value: r, label: r })) },
];

type Status = 'loading' | 'ready' | 'empty' | 'error';

const ROLE_OPTIONS: { role: CreatorRole; label: string }[] = [
  { role: 'dessinateur', label: ROLE_LABEL.dessinateur },
  { role: 'scenariste', label: ROLE_LABEL.scenariste },
];

function SkeletonCard() {
  return (
    <li
      aria-hidden="true"
      className="ep-skeleton-delayed"
      style={{ listStyle: 'none', height: 330, borderRadius: 4, background: 'var(--surface)', opacity: 0.6 }}
    />
  );
}

export default function TrouverClient() {
  const { account, loading: sessionLoading } = useSession();

  // MC-3 — the "Proposer" action on cards/suggestions opens the shared invite modal.
  // The page already gates anonymous visitors (early return below), so opening is always allowed here.
  const [inviteTarget, setInviteTarget] = useState<InviteRecipient | null>(null);

  const [role, setRole] = useState<CreatorRole | null>(null);
  const [genres, setGenres] = useState<string[]>([]);
  const [locations, setLocations] = useState<string[]>([]);
  const [availability, setAvailability] = useState<PartnerAvailability | ''>('');

  const filterKey = JSON.stringify({ role, genres, locations, availability });

  // Round 2 (feedback §1): "Je suis" no longer biases results — no viewerRole. No region default
  // either; genres/locations are multi-value facets sent as repeated query keys.
  function buildQuery(nextPage?: number): URLSearchParams {
    const q = new URLSearchParams();
    if (role) q.set('role', role);
    genres.forEach((g) => q.append('genres', g));
    locations.forEach((l) => q.append('locations', l));
    if (availability) q.set('availability', availability);
    if (nextPage) q.set('page', String(nextPage));
    return q;
  }

  // DR-14: the shared hook owns the load; appended pages layer on top and are dropped by a refetch.
  const feed = useFetchState(
    () => (account ? api.getPartners(buildQuery()) : Promise.resolve(null)),
    [account, filterKey],
  );
  const [directory, setDirectory] = useOverride<PartnersResponse | null>(feed.data);
  const items: PartnerCardData[] = directory?.items ?? [];
  const total = directory?.total ?? 0;
  const page = directory?.page ?? 1;
  const status: Status =
    feed.state === 'loading' ? 'loading' : feed.state === 'error' ? 'error' : items.length === 0 ? 'empty' : 'ready';

  // Independent feed — a failing calls endpoint never blanks the directory (DR-1 pattern).
  const callsFeed = useFetchState(() => (account ? api.getCalls(2) : Promise.resolve(null)), [account]);
  const calls: CallPreview[] = callsFeed.data?.items ?? [];

  async function loadMore() {
    const res = await api.getPartners(buildQuery(page + 1));
    setDirectory((prev) => (prev ? { ...res, items: [...prev.items, ...res.items] } : res));
  }

  const hasMore = status === 'ready' && items.length < total;
  const sentinelRef = useInfiniteScroll(loadMore, hasMore);

  // Single-select "Je cherche" role filter — click the active chip again to clear.
  function toggleRole(next: CreatorRole) {
    setRole((cur) => (cur === next ? null : next));
  }

  function clearAll() {
    setRole(null);
    setGenres([]);
    setLocations([]);
    setAvailability('');
  }

  if (sessionLoading) {
    return <div aria-busy="true" style={{ minHeight: 300 }} />;
  }

  if (!account) {
    return (
      <div style={{ maxWidth: 640, margin: '60px auto', padding: '0 20px', textAlign: 'center' }}>
        <h1 className="trv-title" style={{ marginBottom: 10 }}>
          Trouver des partenaires
        </h1>
        <p style={{ color: 'var(--muted)', fontSize: 14, marginBottom: 20 }}>
          Connectez-vous pour parcourir les portfolios des artistes, au scénario comme au dessin.
        </p>
        <Link href="/connexion?redirect=/trouver" className="ep-btn-primary" style={{ display: 'inline-block', textDecoration: 'none' }}>
          Se connecter
        </Link>
      </div>
    );
  }

  return (
    <div className="trv-page">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        <h1 className="trv-title">Trouver des partenaires</h1>
        {directory && (
          <div style={{ fontSize: 14, color: 'var(--muted)' }}>
            {total} {total > 1 ? 'profils ouverts' : 'profil ouvert'} à une collaboration
          </div>
        )}
      </div>

      {/* Filter row — auto-applies on change. Genres/Localisation are the approved multi-select
          deviation (the redesign draws single "▾" triggers). */}
      <div role="group" aria-label="Je cherche :" style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13, fontWeight: 700 }}>Je cherche :</span>
        <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
          {ROLE_OPTIONS.map(({ role: r, label }) => (
            <button
              key={r}
              type="button"
              aria-pressed={role === r}
              onClick={() => toggleRole(r)}
              className="trv-tap"
              style={toggleChip(role === r)}
            >
              {label}
            </button>
          ))}
        </div>
        <span aria-hidden="true" className="trv-divider" />
        <OnBrandMultiSelect label="Genres" options={GENRE_OPTIONS} values={genres} onChange={setGenres} />
        <OnBrandMultiSelect label="Localisation" options={LOCATION_OPTIONS} values={locations} onChange={setLocations} searchable />
        <OnBrandSelect
          aria-label="Disponibilité"
          value={availability}
          onChange={(e) => setAvailability(e.target.value as PartnerAvailability | '')}
          className="trv-tap"
          style={{
            width: 'auto',
            padding: '8px 12px',
            ...(availability ? { background: 'var(--red)', borderColor: 'var(--red)', color: '#fff' } : null),
          }}
        >
          <option value="">Dispo : toutes</option>
          {PARTNER_AVAILABILITIES.map((a) => (
            <option key={a.key} value={a.key}>
              {a.fr}
            </option>
          ))}
        </OnBrandSelect>
        <div style={{ flex: 1 }} />
        <button
          type="button"
          onClick={clearAll}
          className="trv-tap"
          style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', background: 'none', border: 'none', cursor: 'pointer', padding: '6px 0', fontFamily: 'inherit' }}
        >
          Tout effacer
        </button>
      </div>

      <div className="ep-trouver-results trv-results">
        <div style={{ flex: 1, minWidth: 0 }}>
          {status === 'loading' && (
            <ul className="ep-partners-grid" role="status" aria-label="Chargement des partenaires…" style={{ margin: 0, padding: 0, gap: 16 }}>
              {Array.from({ length: 6 }).map((_, i) => (
                <SkeletonCard key={i} />
              ))}
            </ul>
          )}

          {status === 'error' && (
            <div role="alert" style={{ padding: '30px 0', textAlign: 'center' }}>
              <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, marginBottom: 12 }}>
                Impossible de charger les partenaires.
              </p>
              <button type="button" onClick={feed.retry} className="ep-btn-primary">
                Réessayer
              </button>
            </div>
          )}

          {status === 'empty' && (
            <p style={{ color: 'var(--muted)', fontSize: 14, padding: '30px 0', margin: 0 }}>
              Personne ne correspond à ces filtres.
            </p>
          )}

          {status === 'ready' && (
            <>
              <ul className="ep-partners-grid" style={{ margin: 0, padding: 0, gap: 16 }}>
                {items.map((partner) => (
                  <PartnerCard
                    key={partner.userId}
                    partner={partner}
                    onProposer={(p) =>
                      setInviteTarget({
                        userId: p.userId,
                        name: p.name,
                        avatarUrl: p.avatarUrl,
                        subtitle: [ROLE_LABEL[p.role], p.location].filter(Boolean).join(', '),
                      })
                    }
                  />
                ))}
              </ul>
              {items.length < total && (
                <div style={{ textAlign: 'center', marginTop: 24 }}>
                  {/* Auto-load sentinel — fires loadMore on scroll; the button stays as a fallback. */}
                  <div ref={sentinelRef} aria-hidden="true" style={{ height: 1 }} />
                  <button type="button" onClick={loadMore} className="ep-btn-secondary">
                    Charger plus
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {/* Aside (redesign DOM order: after the grid) — ≤1024px the shared .ep-suggestions-aside rule
            stacks it full width under the grid. Both panels are independent feeds. */}
        <div className="ep-suggestions-aside trv-aside">
          <SuggestionsAside
            onProposer={(s) =>
              setInviteTarget({
                userId: s.userId,
                name: s.name,
                avatarUrl: s.avatarUrl,
                subtitle: s.genre ? `${ROLE_LABEL[s.role]}, ${s.genre}` : ROLE_LABEL[s.role],
              })
            }
          />
          <CallsPreview calls={calls} />
        </div>
      </div>

      {inviteTarget && <InviteModal recipient={inviteTarget} onClose={() => setInviteTarget(null)} />}
    </div>
  );
}
