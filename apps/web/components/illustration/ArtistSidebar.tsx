'use client';

// DR-6 FE-T4 (FE-6, FE-7, FE-8, FE-11) — the illustration aside. Redesign P19 (296px column of
// surface cards, no borders): the action card (slot), « L'artiste » (avatar, name, role · city,
// Suivre + Message), « Détails » rows, the Collections box (slot), « Si c'est la vôtre » (owner
// slot). « Ses autres illustrations » is not drawn in the redesign but is real data (GET
// /illustrations/:id/more), so it stays as the last card in the same idiom. The redesign's follower
// count has no data behind it; Suivre stays the deferred stub, Message opens a DM (MC-9).
import Link from 'next/link';
import type { IllustrationArtist, GalleryIllustrationCard, AccountSummary } from '@encre-et-plume/shared';
import FollowButton from '../FollowButton';
import { usePersonalAction } from '../../lib/usePersonalAction';
import { useMessaging } from '../../lib/messaging';
import { formatPublishedDate } from '../../lib/illustration';
import { coverStyle } from '../../lib/cover';
import Parts from '../Parts';

const card: React.CSSProperties = {
  background: 'var(--surface)',
  borderRadius: 4,
  padding: 17,
  display: 'flex',
  flexDirection: 'column',
};
const eyebrow: React.CSSProperties = {
  fontSize: 10,
  letterSpacing: '.16em',
  textTransform: 'uppercase',
  color: 'var(--muted2)',
  fontWeight: 700,
};

export default function ArtistSidebar({
  artist,
  categoryLabel,
  publishedAt,
  dimensionsLabel,
  tools,
  license,
  more,
  account,
  actions,
  editAction,
  belowDetails,
}: {
  artist: IllustrationArtist;
  categoryLabel: string;
  publishedAt: string | null;
  dimensionsLabel: string | null;
  tools: string | null;
  license: string;
  more: GalleryIllustrationCard[];
  account: AccountSummary | null;
  /** The J'aime / Ma liste / ⋯ action card, first in the aside. */
  actions?: React.ReactNode;
  /** Owner-only illustration-edit action, in its own « Si c'est la vôtre » card. */
  editAction?: React.ReactNode;
  /** Content slotted directly UNDER Détails (the Collections box). */
  belowDetails?: React.ReactNode;
}) {
  const { trigger, notice } = usePersonalAction(account);
  const { openDm } = useMessaging();
  const isSelf = !!account && account.id === artist.id;

  const rows: [string, string][] = [
    ['Catégorie', categoryLabel],
    ['Publié', formatPublishedDate(publishedAt)],
    ['Dimensions', dimensionsLabel ?? 'Non renseignées'],
    ['Outils', tools ?? 'Non renseignés'],
    ['Licence', license],
  ];

  return (
    <aside className="ep-illustration-sidebar ep-illus-aside" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {actions}

      <div style={{ ...card, gap: 14 }}>
        <div style={eyebrow}>L&apos;artiste</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
          <span
            aria-hidden="true"
            style={{
              width: 48,
              height: 48,
              borderRadius: '50%',
              flex: '0 0 auto',
              ...(artist.avatar
                ? { backgroundImage: `url(${artist.avatar})`, backgroundSize: 'cover', backgroundPosition: 'center' }
                : {
                    backgroundColor: 'var(--chip)',
                    backgroundImage: 'radial-gradient(var(--ink) 1.4px,transparent 1.5px)',
                    backgroundSize: '5px 5px',
                  }),
            }}
          />
          <span style={{ minWidth: 0 }}>
            {artist.slug ? (
              <Link href={`/${artist.slug}`} style={{ display: 'block', fontSize: 16, fontWeight: 700, color: 'var(--ink)', textDecoration: 'none' }}>
                {artist.name}
              </Link>
            ) : (
              <b style={{ display: 'block', fontSize: 16 }}>{artist.name}</b>
            )}
            <Parts items={[artist.role, artist.city]} style={{ fontSize: 12, color: 'var(--muted2)' }} />
          </span>
        </div>
        {!isSelf && (
          <div style={{ display: 'flex', gap: 8 }}>
            {artist.id && <FollowButton creatorId={artist.id} name={artist.name} account={account} style={{ flex: 1, padding: 9 }} />}
            <button
              type="button"
              onClick={() => (account && artist.id ? void openDm(artist.id) : trigger())}
              className="ep-btn-secondary"
              style={{ flex: 1, padding: 9 }}
            >
              Message
            </button>
          </div>
        )}
        {notice && (
          <p role="status" style={{ margin: 0, fontSize: 12, color: 'var(--muted)', fontWeight: 700, textAlign: 'center' }}>
            Bientôt disponible
          </p>
        )}
      </div>

      <div style={{ ...card, gap: 4 }}>
        <div style={{ ...eyebrow, marginBottom: 7 }}>Détails</div>
        {rows.map(([label, value]) => (
          <div key={label} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 13, padding: '7px 0', borderBottom: '1px solid var(--line)' }}>
            <span style={{ color: 'var(--muted2)' }}>{label}</span>
            <b style={{ textAlign: 'right' }}>{value}</b>
          </div>
        ))}
      </div>

      {belowDetails}

      {editAction && (
        <div style={{ ...card, gap: 9 }}>
          <div style={eyebrow}>Si c&apos;est la vôtre</div>
          {editAction}
        </div>
      )}

      {more.length > 0 && (
        <div style={{ ...card, gap: 11 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span style={eyebrow}>Ses autres illustrations</span>
            {/* CS-13 / DR-6: browse ALL of this artist's illustrations in the Galerie (artist facet). */}
            {artist.slug && (
              <Link
                href={`/galerie?artist=${encodeURIComponent(artist.slug)}`}
                style={{ marginLeft: 'auto', fontSize: 12, fontWeight: 700, color: 'var(--red-text)', textDecoration: 'none' }}
              >
                Tout voir
              </Link>
            )}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
            {more.map((item) => (
              <Link key={item.id} href={`/illustration/${item.id}`} style={{ color: 'var(--ink)', textDecoration: 'none', minWidth: 0 }}>
                <span
                  role="img"
                  aria-label={item.title}
                  style={{ display: 'block', aspectRatio: '1', border: '1px solid var(--line)', borderRadius: 4, ...coverStyle(item.id, item.thumbnail) }}
                />
                <b style={{ display: 'block', paddingTop: 6, fontSize: 12, overflowWrap: 'anywhere' }}>{item.title}</b>
              </Link>
            ))}
          </div>
        </div>
      )}
    </aside>
  );
}
