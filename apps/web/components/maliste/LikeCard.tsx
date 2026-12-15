'use client';

// DR-8 F5 — "Coups de cœur" card. Same card as the Ma liste one (redesign P9b — the Coups de cœur tab
// is not drawn, so it reuses the drawn card): hatched 3:4 cover, ink ✕ tag, title, « {genre} · ♥ {count} ».
// Whole card is a Link to the work page [[DR-3]]. DR-9 FE7: the ✕ is the "unlike" control (sibling of
// the Link — a <button> nested inside an <a> is invalid HTML).
import Link from 'next/link';
import type { LikedWorkDto } from '@encre-et-plume/shared';
import { coverStyle } from '../../lib/cover';
import { formatLikeCount } from '../../lib/home';
import { HeartIcon } from '../icons';
import { RemoveTag } from './ListCard';
import Parts from '../Parts';

/** « ♥ 8,1k » — the like count with its accessible name. */
export function LikeCount({ count }: { count: number }) {
  return (
    <span
      aria-label={`${formatLikeCount(count)} j'aime`}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 3, verticalAlign: 'middle' }}
    >
      <HeartIcon size={10} style={{ color: 'var(--red-text)' }} />
      {formatLikeCount(count)}
    </span>
  );
}

export default function LikeCard({ item, onRemove }: { item: LikedWorkDto; onRemove: (slug: string) => void }) {
  return (
    <div className="ep-ml-card">
      <Link href={`/oeuvre/${item.slug}`} className="ep-ml-link">
        <div className="ep-ml-cover" role="img" aria-label={item.title} style={coverStyle(item.slug, item.cover)} />
        <b style={{ fontSize: 12 }}>{item.title}</b>
        <span style={{ fontSize: 10, color: 'var(--muted2)' }}>
          <Parts lead items={[item.genre, <LikeCount key="likes" count={item.likeCount} />]} />
        </span>
      </Link>
      <RemoveTag label="Retirer le j'aime" onClick={() => onRemove(item.slug)} />
    </div>
  );
}
