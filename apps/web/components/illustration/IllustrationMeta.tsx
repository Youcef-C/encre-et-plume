// DR-6 FE-T3 (FE-4) — meta block. Redesign P19: Anton 38 title, byline "par <artist> · <catégorie> ·
// ♥ N" (red), description (15/1.7, max 680px), then two chip rows — genres as filled `--chip` tags
// (-> /galerie?genre=<id> facet) and freetext `#hashtag` outline tags (-> /galerie?tags=<tag>).
// `likeCount` is the live count from the action card (falls back to the fetched one).
import Link from 'next/link';
import { resolveGenreId, type IllustrationDetail } from '@encre-et-plume/shared';
import { EMPTY_GALLERY_FILTERS, filtersToGalleryQuery } from '../../lib/gallery';
import { formatLikeCount } from '../../lib/home';
import { HeartIcon } from '../icons';
import Parts from '../Parts';

const chip: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  fontSize: 12,
  fontWeight: 700,
  borderRadius: 4,
  padding: '6px 11px',
  textDecoration: 'none',
};
const genreChip: React.CSSProperties = { ...chip, background: 'var(--chip)', color: 'var(--ink)' };
const tagChip: React.CSSProperties = { ...chip, border: '1px solid var(--line)', color: 'var(--muted)' };
const row: React.CSSProperties = { display: 'flex', gap: 7, flexWrap: 'wrap' };

export default function IllustrationMeta({ detail, likeCount }: { detail: IllustrationDetail; likeCount?: number }) {
  const likes = formatLikeCount(likeCount ?? detail.likeCount);
  return (
    <>
      <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 38, lineHeight: 1, textTransform: 'uppercase', margin: 0, overflowWrap: 'anywhere' }}>
        {detail.title}
      </h1>
      <div style={{ fontSize: 14, color: 'var(--muted)', fontWeight: 500 }}>
        <Parts
          peers
          items={[
            <>
              par <b>{detail.artist.name}</b>
            </>,
            detail.categoryLabel,
            <span key="likes"
              aria-label={`${likes} j'aime`}
              style={{ color: 'var(--red-text)', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 3, verticalAlign: 'middle' }}
            >
              <HeartIcon size={12} /> {likes}
            </span>,
          ]}
        />
      </div>
      {detail.description && <p style={{ fontSize: 15, lineHeight: 1.7, maxWidth: 680, margin: 0 }}>{detail.description}</p>}
      {(detail.genres ?? []).length > 0 && (
        <div style={row}>
          {(detail.genres ?? []).map((label) => {
            const id = resolveGenreId(label);
            return id ? (
              <Link
                key={label}
                href={`/galerie?${filtersToGalleryQuery({ ...EMPTY_GALLERY_FILTERS, genre: [id] })}`}
                aria-label={`Filtrer par ${label}`}
                className="ep-tag-chip ep-illus-chip"
                style={genreChip}
              >
                {label}
              </Link>
            ) : (
              <span key={label} style={genreChip}>
                {label}
              </span>
            );
          })}
        </div>
      )}
      {detail.hashtags.length > 0 && (
        <div style={row}>
          {detail.hashtags.map((tag) => (
            <Link
              key={tag}
              href={`/galerie?${filtersToGalleryQuery({ ...EMPTY_GALLERY_FILTERS, tags: [tag] })}`}
              aria-label={`Rechercher le hashtag #${tag}`}
              className="ep-tag-chip ep-illus-chip"
              style={tagChip}
            >
              #{tag}
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
