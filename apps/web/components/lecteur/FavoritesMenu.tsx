'use client';

// DR-4 — the « Vos favoris » quick-switch menu (redesign P3, title « Ch. N ▾ »). Shared by the top
// bar and the « Plein écran » bar's « Favoris ▾ » switch; the caller anchors it (useAnchoredPopover)
// and gives it the shared panel skin. Rows are favorite titles, then « Voir toute la série » and
// « Ma liste ».
import Link from 'next/link';
import type { FavoriteWorkDto } from '@encre-et-plume/shared';

type Props = {
  favorites: FavoriteWorkDto[];
  signedIn: boolean;
  workSlug: string;
};

const row: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 9,
  padding: '8px 13px',
  fontSize: 13,
  textDecoration: 'none',
};
const note: React.CSSProperties = { padding: '8px 13px', fontSize: 12, color: 'var(--muted)' };

export default function FavoritesMenu({ favorites, signedIn, workSlug }: Props) {
  return (
    <div>
      <div style={{ padding: '8px 13px 4px', fontSize: 10, letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--muted2)', fontWeight: 700 }}>
        Vos favoris
      </div>
      {!signedIn && (
        <div style={note}>
          <Link href="/connexion" style={{ color: 'var(--red-text)', fontWeight: 700 }}>
            Se connecter
          </Link>{' '}
          pour voir vos favoris.
        </div>
      )}
      {signedIn && favorites.length === 0 && <div style={note}>Aucun favori pour l&apos;instant.</div>}
      {signedIn &&
        favorites.map((fav) => (
          <Link key={fav.slug} href={`/lecteur/${fav.slug}`} className="ep-menu-item" style={row}>
            {fav.title}
          </Link>
        ))}
      <div style={{ height: 1, background: 'var(--line)', margin: '5px 0' }} />
      <Link href={`/oeuvre/${workSlug}`} className="ep-menu-item" style={row}>
        Voir toute la série
      </Link>
      <Link href="/ma-liste" className="ep-menu-item" style={row}>
        Ma liste
      </Link>
    </div>
  );
}
