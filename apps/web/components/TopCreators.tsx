// 4A — « Artistes populaires · dessin & scénario ». Replica of the redesign Accueil section (Studio -
// Directions, #4a): five centred cards, round halftone avatar, name, role, « Suivre ».
// Data: the Classement « créateurs » ranking (top 5 by trending score); while no profile has a
// trending score yet it falls back to the home top artist + top scénariste. The redesign's
// « N abonné·es » is omitted (no follower count in the API) and « Suivre » opens the profile, where
// following will live (PUB-4 — no follow endpoint yet).
import Link from 'next/link';
import type { RankingEntry, TopCreatorsResponse } from '@encre-et-plume/shared';
import { ROLE_LABEL } from '../lib/calls';
import { dotAvatar } from './oeuvre/Sidebar';

export interface PopularArtist {
  id: string;
  name: string;
  href: string;
  avatar: string | null;
  role: string;
}

export function artistsFromRanking(entries: RankingEntry[]): PopularArtist[] {
  return entries.slice(0, 5).map((e) => ({ id: e.id, name: e.title, href: e.href, avatar: e.cover, role: e.meta }));
}

export function artistsFromTopCreators(top: TopCreatorsResponse): PopularArtist[] {
  return [top.artist, top.scenarist]
    .filter((c) => c !== null)
    .map((c) => ({ id: c.id, name: c.name, href: `/${c.slug}`, avatar: c.avatar, role: ROLE_LABEL[c.role] }));
}

export default function TopCreators({ artists }: { artists: PopularArtist[] }) {
  return (
    <section className="acc-section" aria-labelledby="acc-artists-title">
      <div className="acc-head">
        <h2 id="acc-artists-title">Artistes populaires</h2>
        <span className="acc-head-sub">dessin &amp; scénario</span>
        <Link href="/classement?category=createurs" className="acc-head-link">
          Tout voir
        </Link>
      </div>
      <div className="acc-artists">
        {artists.map((a) => (
          <div
            key={a.id}
            className="acc-card"
            style={{ padding: 14, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, textAlign: 'center', minWidth: 0 }}
          >
            <span aria-hidden="true" style={dotAvatar(56, a.avatar)} />
            <Link href={a.href} className="acc-ellipsis" style={{ maxWidth: '100%', fontSize: 13, fontWeight: 700, color: 'inherit', textDecoration: 'none' }}>
              {a.name}
            </Link>
            <span style={{ fontSize: 11, color: 'var(--muted2)' }}>{a.role}</span>
            <Link
              href={a.href}
              className="ep-btn-compact ep-btn-compact--secondary"
              aria-label={`Suivre ${a.name}`}
              style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', textDecoration: 'none', whiteSpace: 'nowrap' }}
            >
              Suivre
            </Link>
          </div>
        ))}
      </div>
    </section>
  );
}
