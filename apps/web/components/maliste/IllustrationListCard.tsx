'use client';

// DR-8/DR-9 addendum — illustration card for "Ma liste & coups de cœur". Redesign P9b « Illustrations
// enregistrées »: square hatched cover with the ink ✕ tag top-right and the red « ILL. » tag bottom-left,
// title, artist. The remove ✕ is a sibling of the Link (a <button> inside an <a> is invalid HTML).
import Link from 'next/link';
import type { LikedIllustrationDto } from '@encre-et-plume/shared';
import { coverStyle } from '../../lib/cover';
import { RemoveTag } from './ListCard';
import { LikeCount } from './LikeCard';
import Parts from '../Parts';

export default function IllustrationListCard({
  item,
  onRemove,
  showLikes = false,
}: {
  item: LikedIllustrationDto;
  onRemove?: (id: string) => void;
  // Likes tab: mirror LikeCard and show the ♥ like count. Saved tab (default): the work cards show
  // reading-progress not ♥, so illustration cards stay consistent within that tab and omit it.
  showLikes?: boolean;
}) {
  return (
    <div className="ep-ml-card">
      <Link href={`/illustration/${item.id}`} className="ep-ml-link">
        <div className="ep-ml-cover ep-ml-cover--square" role="img" aria-label={item.title} style={coverStyle(item.id, item.image)}>
          <span aria-hidden="true" className="ep-ml-ill-tag">
            ILL.
          </span>
        </div>
        <b style={{ fontSize: 12 }}>{item.title}</b>
        <span style={{ fontSize: 10, color: 'var(--muted2)' }}>
          <Parts lead items={[item.artistName, showLikes && <LikeCount count={item.likeCount} />]} />
        </span>
      </Link>
      {onRemove && <RemoveTag label={`Retirer ${item.title}`} onClick={() => onRemove(item.id)} />}
    </div>
  );
}
