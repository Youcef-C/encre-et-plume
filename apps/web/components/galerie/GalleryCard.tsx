'use client';

// DR-5 FE-9 — gallery grid card. Redesign P6: hatched/real square tile (1px line, 4px radius), title
// 12px bold, artist 11px muted2. Clicking the tile opens the quick preview (redesign: "Clic sur une
// vignette, aperçu rapide"); the title links to the illustration page, the artist to their profile.
import Link from 'next/link';
import type { GalleryIllustrationCard } from '@encre-et-plume/shared';
import { coverStyle } from '../../lib/cover';
import { useSession } from '../../lib/session';
import { useAgeCleared } from '../../lib/ageGate';
import Cover18Overlay from '../age/Cover18Overlay';

export default function GalleryCard({
  illustration,
  onQuickPreview,
}: {
  illustration: GalleryIllustrationCard;
  onQuickPreview: (id: string) => void;
}) {
  const { id, title, artistName, artistSlug, thumbnail, is18plus } = illustration;
  const { account } = useSession();
  const cleared = useAgeCleared(account);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 7, minWidth: 0 }}>
      <div className="ep-gal-tile" style={{ position: 'relative' }}>
        <div
          data-testid="gallery-cover"
          role="img"
          aria-label={title}
          className="ep-gal-cover"
          style={{ position: 'relative', aspectRatio: '1', border: '1px solid var(--line)', borderRadius: 4, overflow: 'hidden', ...coverStyle(id, thumbnail) }}
        >
          <Cover18Overlay is18plus={is18plus} cleared={cleared} label="Illustration 18+" />
        </div>
        {/* Sibling overlay button (not a wrapper) so the 18+ badge stays an exposed role="img". */}
        <button
          type="button"
          onClick={() => onQuickPreview(id)}
          aria-label={`Aperçu rapide de ${title}`}
          title="Aperçu rapide"
          style={{ position: 'absolute', inset: 0, zIndex: 3, background: 'transparent', border: 'none', borderRadius: 4, cursor: 'zoom-in', padding: 0 }}
        />
      </div>
      <Link href={`/illustration/${id}`} style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink)', textDecoration: 'none', overflowWrap: 'anywhere' }}>
        {title}
      </Link>
      <span style={{ fontSize: 11, color: 'var(--muted2)' }}>
        {artistSlug ? (
          <Link href={`/${artistSlug}`} style={{ color: 'inherit', textDecoration: 'none' }}>
            {artistName}
          </Link>
        ) : (
          artistName
        )}
      </span>
    </div>
  );
}
