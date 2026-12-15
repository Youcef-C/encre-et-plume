'use client';

// DR-5 FE-8 — trending band. Redesign P6: one dark ink band — 104×76 thumbnail, red eyebrow, Anton
// title, artist line, red "Voir l'illustration" CTA. Shows the rank-1 item of GET
// /illustrations/trending. The API ranks on a rolling 7-day like delta and returns no view counts, so
// the eyebrow reads "Tendance cette semaine" and the line shows the like count (the redesign's
// "Tendance aujourd'hui" / "1 240 vues aujourd'hui" have no data behind them). Clicking the thumbnail
// opens the quick preview (redesign: "Clic sur une vignette, aperçu rapide").
import Link from 'next/link';
import type { GalleryFeatureCard } from '@encre-et-plume/shared';
import { formatLikeCount } from '../../lib/home';
import { coverStyle } from '../../lib/cover';
import { useSession } from '../../lib/session';
import { useAgeCleared } from '../../lib/ageGate';
import Cover18Overlay from '../age/Cover18Overlay';
import Parts from '../Parts';

export default function TrendingFeature({
  items,
  onQuickPreview,
}: {
  items: GalleryFeatureCard[];
  onQuickPreview: (id: string) => void;
}) {
  const { account } = useSession();
  const cleared = useAgeCleared(account);
  const item = items[0];
  if (!item) return null;

  return (
    <section
      aria-label="Tendance cette semaine"
      className="ep-gal-trend"
      // Near-black in BOTH redesign frames → the --bar pair (var(--ink) would turn light in dark mode).
      style={{ background: 'var(--bar)', color: 'var(--bar-text)', borderRadius: 4, padding: 17, display: 'flex', gap: 18, alignItems: 'center' }}
    >
      <div className="ep-gal-tile" style={{ position: 'relative', flex: '0 0 auto' }}>
        <div
          data-testid="trending-feature-cover"
          role="img"
          aria-label={item.title}
          className="ep-gal-cover"
          style={{ position: 'relative', width: 104, height: 76, border: '1px solid var(--line)', borderRadius: 4, overflow: 'hidden', ...coverStyle(item.id, item.thumbnail) }}
        >
          <Cover18Overlay is18plus={item.is18plus} cleared={cleared} label="Illustration 18+" />
        </div>
        {/* Sibling overlay button (not a wrapper) so the 18+ badge stays an exposed role="img". */}
        <button
          type="button"
          onClick={() => onQuickPreview(item.id)}
          aria-label={`Aperçu rapide de ${item.title}`}
          title="Aperçu rapide"
          style={{ position: 'absolute', inset: 0, zIndex: 3, background: 'transparent', border: 'none', borderRadius: 4, cursor: 'zoom-in', padding: 0 }}
        />
      </div>
      <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
        <span style={{ fontSize: 10, letterSpacing: '.16em', textTransform: 'uppercase', color: 'var(--red-text)', fontWeight: 700 }}>
          Tendance cette semaine
        </span>
        <b style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 24, lineHeight: 1.05, textTransform: 'uppercase' }}>{item.title}</b>
        {/* No opacity: on the bar the light part already drops to the bar-safe grey. */}
        <Parts items={[item.artistName, `${formatLikeCount(item.likeCount)} j'aime`]} style={{ fontSize: 12 }} />
      </span>
      <div className="ep-gal-trend-spacer" style={{ flex: 1 }} />
      <Link
        href={`/illustration/${item.id}`}
        className="ep-btn-primary ep-gal-trend-cta"
        style={{ fontSize: 12, padding: '10px 15px', whiteSpace: 'nowrap', textDecoration: 'none', flex: '0 0 auto' }}
      >
        Voir l&apos;illustration
      </Link>
    </section>
  );
}
