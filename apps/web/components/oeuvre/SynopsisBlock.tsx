// DR-3 FE-3 — Synopsis + tag row + roman-only prose excerpt. Replica of the redesign P2 « Synopsis ».
// F-22: the tag row is the work's genre + themes as clickable genre chips -> the Découvrir genre
// facet (freetext work hashtags are not rendered — they still feed isMatureContent()).
import Link from 'next/link';
import { resolveGenreId, type WorkDetail } from '@encre-et-plume/shared';
import { EMPTY_FILTERS, filtersToQuery } from '../../lib/catalog';
import Parts from '../Parts';

const chipStyle: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 700,
  background: 'var(--chip)',
  color: 'var(--ink)',
  borderRadius: 4,
  padding: '5px 10px',
  textDecoration: 'none',
};

export const sectionTitle: React.CSSProperties = {
  fontFamily: 'var(--font-display)',
  fontSize: 22,
  fontWeight: 400,
  textTransform: 'uppercase',
  margin: 0,
};

export default function SynopsisBlock({ work }: { work: WorkDetail }) {
  const showExcerpt = work.format === 'Roman' && !!work.proseExcerpt;
  // genre first, then themes, minus any theme that duplicates the genre.
  const tags = [work.genre, ...(work.themes ?? []).filter((t) => t !== work.genre)];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
      <h2 style={sectionTitle}>Synopsis</h2>
      <p style={{ fontSize: 14, lineHeight: 1.65, color: 'var(--muted)', maxWidth: 660, margin: 0 }}>{work.synopsis}</p>
      <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', marginTop: 4 }}>
        {tags.map((tag) => {
          const id = resolveGenreId(tag);
          return id ? (
            <Link
              key={tag}
              href={`/decouvrir?${filtersToQuery({ ...EMPTY_FILTERS, genre: [id] })}`}
              aria-label={`Filtrer par ${tag}`}
              className="ep-tag-chip"
              style={chipStyle}
            >
              {tag}
            </Link>
          ) : (
            <span key={tag} style={chipStyle}>
              {tag}
            </span>
          );
        })}
      </div>

      {/* Roman only — no drawn frame; a surface card in the redesign's idiom. */}
      {showExcerpt && (
        <div style={{ background: 'var(--surface)', borderRadius: 4, padding: '17px 18px', marginTop: 10 }}>
          <div style={{ fontSize: 10, letterSpacing: '.16em', textTransform: 'uppercase', color: 'var(--muted2)', fontWeight: 700, marginBottom: 10 }}>
            <Parts lead items={['Extrait', 'Chapitre 1']} />
          </div>
          <p style={{ fontSize: 13, lineHeight: 1.6, margin: 0, color: 'var(--ink)' }}>{work.proseExcerpt}</p>
          <Link
            href={`/lecteur/${work.slug}`}
            style={{ display: 'inline-block', marginTop: 12, fontSize: 13, fontWeight: 700, color: 'var(--red-text)', textDecoration: 'none' }}
          >
            Lire la suite →
          </Link>
        </div>
      )}
    </div>
  );
}
