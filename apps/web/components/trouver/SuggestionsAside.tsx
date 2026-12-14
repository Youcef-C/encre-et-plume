'use client';

// MC-2 — "Suggestions" panel, replica of the redesign P4 aside's dark card: Anton title, the
// "D'après vos genres et votre rythme" subtitle, then one row per suggestion (32px avatar, name,
// role · genre, affinity % in red). Story-required additions the drawn row doesn't carry: the
// reason line, the name as the profile link (F-3) and a "Proposer" action (MC-3). Self-fetching
// independent feed (fetch once on mount), so a failure here never blanks the directory grid.
import Link from 'next/link';
import { type MatchSuggestion, type MatchSuggestionsResponse } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { ROLE_LABEL } from '../../lib/calls';
import { useFetchState } from '../../lib/useFetchState';
import { PersonAvatar } from './PartnerCard';
import Parts from '../Parts';

// The panel is near-black in both redesign frames → the --bar tokens (never --ink, which turns light in
// dark mode). Its muted text is the redesign's #a8a8a5 in both, derived from those tokens.
const mutedOnInk = 'color-mix(in srgb, var(--bar-text) 68%, var(--bar))';

type Status = 'loading' | 'ready' | 'empty' | 'error';

function SuggestionRow({ item, onProposer }: { item: MatchSuggestion; onProposer: (item: MatchSuggestion) => void }) {
  const { name, slug, role, genre, avatarUrl, affinityScore, reason } = item;

  return (
    <li style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
        <PersonAvatar url={avatarUrl} name={name} size={32} />
        <span style={{ minWidth: 0 }}>
          <Link
            href={`/${slug}`}
            aria-label={`Profil de ${name}`}
            style={{ display: 'block', fontSize: 12, fontWeight: 700, color: 'inherit', textDecoration: 'none' }}
          >
            {name}
          </Link>
          <Parts items={[ROLE_LABEL[role], genre]} style={{ color: mutedOnInk, fontSize: 11 }} />
        </span>
        <span style={{ marginLeft: 'auto', fontSize: 11, fontWeight: 700, color: 'var(--red-text)', flex: 'none' }}>
          <span className="sr-only">affinité </span>
          {affinityScore}%
        </span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft: 41 }}>
        <span style={{ flex: 1, minWidth: 0, fontSize: 11, color: mutedOnInk }}>{reason}</span>
        <button
          type="button"
          onClick={() => onProposer(item)}
          aria-label={`Proposer une collaboration à ${name}`}
          className="ep-btn-compact ep-btn-compact--primary trv-tap"
          style={{ fontSize: 11, padding: '4px 9px', minHeight: 26, flex: 'none' }}
        >
          Proposer
        </button>
      </div>
    </li>
  );
}

export default function SuggestionsAside({ onProposer }: { onProposer: (item: MatchSuggestion) => void }) {
  const feed = useFetchState(api.getMatchSuggestions, []);
  const data: MatchSuggestionsResponse | null = feed.data;
  const status: Status =
    feed.state === 'loading'
      ? 'loading'
      : feed.state === 'error'
        ? 'error'
        : (data?.items.length ?? 0) === 0
          ? 'empty'
          : 'ready';

  return (
    <aside
      aria-label="Suggestions par affinité de style & genre"
      style={{ background: 'var(--bar)', color: 'var(--bar-text)', borderRadius: 4, padding: 17 }}
    >
      <div style={{ fontFamily: 'var(--font-display)', fontSize: 17, textTransform: 'uppercase', marginBottom: 3 }}>
        Suggestions
      </div>
      <div style={{ fontSize: 11, color: mutedOnInk, marginBottom: 13 }}>D&apos;après vos genres et votre rythme</div>

      {status === 'loading' && (
        <ul
          role="status"
          aria-label="Chargement des suggestions…"
          style={{ display: 'flex', flexDirection: 'column', gap: 13, margin: 0, padding: 0 }}
        >
          {[0, 1, 2].map((i) => (
            <li
              key={i}
              aria-hidden="true"
              className="ep-skeleton-delayed"
              style={{ listStyle: 'none', height: 32, borderRadius: 4, background: mutedOnInk, opacity: 0.25 }}
            />
          ))}
        </ul>
      )}

      {status === 'error' && (
        <div role="alert">
          <p style={{ fontSize: 12, margin: '0 0 10px' }}>Impossible de charger les suggestions.</p>
          <button
            type="button"
            onClick={feed.retry}
            className="ep-btn-compact ep-btn-compact--primary trv-tap"
          >
            Réessayer
          </button>
        </div>
      )}

      {status === 'empty' && (
        <p style={{ fontSize: 12, color: mutedOnInk, margin: 0, lineHeight: 1.5 }}>
          {data?.incompleteProfile
            ? 'Complétez votre profil pour recevoir des suggestions.'
            : 'Aucune suggestion pour le moment.'}
        </p>
      )}

      {status === 'ready' && data && (
        <ul style={{ display: 'flex', flexDirection: 'column', gap: 13, margin: 0, padding: 0 }}>
          {data.items.map((item) => (
            <SuggestionRow key={item.userId} item={item} onProposer={onProposer} />
          ))}
        </ul>
      )}
    </aside>
  );
}
