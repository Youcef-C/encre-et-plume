// DR-2 FE-6 — catalog work card. Replica of the redesign DÉCOUVRIR grid tile (p1): a portrait 3/4
// manga-cover frame (hatch placeholder when there is no cover), bold title, « Genre · N ch. ».
// `layout="list"` is the « Liste » view (the redesign draws only the toggle): the classement row
// idiom — 52px 3/4 cover, title, meta — on one line.
'use client';

import Link from 'next/link';
import type { CatalogWorkCard } from '@encre-et-plume/shared';
import { coverStyle } from '../../lib/cover';
import { useSession } from '../../lib/session';
import { useAgeCleared } from '../../lib/ageGate';
import Cover18Overlay from '../age/Cover18Overlay';
import Parts from '../Parts';

/** Corner tab, the redesign's « NOUVEAU » badge shape — inked, glued to the cover's top-right corner. */
const tab: React.CSSProperties = {
  background: 'var(--ink)',
  color: 'var(--paper)',
  fontSize: 9,
  fontWeight: 700,
  padding: '3px 7px',
  textTransform: 'uppercase',
  letterSpacing: '.04em',
  borderRadius: '0 4px 0 4px',
};

export default function CatalogCard({ work, layout = 'grid' }: { work: CatalogWorkCard; layout?: 'grid' | 'list' }) {
  const { account } = useSession();
  const cleared = useAgeCleared(account);
  const list = layout === 'list';

  return (
    <Link
      href={`/oeuvre/${work.slug}`}
      style={{
        display: 'flex',
        flexDirection: list ? 'row' : 'column',
        alignItems: list ? 'center' : undefined,
        gap: list ? 16 : 8,
        padding: list ? '14px 18px' : undefined,
        borderBottom: list ? '1px solid var(--line)' : undefined,
        color: 'inherit',
        textDecoration: 'none',
        minWidth: 0,
      }}
    >
      <div
        data-testid="catalog-cover"
        style={{
          position: 'relative',
          aspectRatio: '3 / 4',
          width: list ? 52 : '100%',
          flex: list ? '0 0 auto' : undefined,
          border: '1px solid var(--line)',
          borderRadius: 4,
          overflow: 'hidden',
          ...coverStyle(work.id, work.cover),
        }}
      >
        <Cover18Overlay is18plus={work.is18plus} cleared={cleared} label="Œuvre 18+" />
        {!list && (work.format === 'Roman' || work.complete) && (
          <span style={{ position: 'absolute', top: 0, right: 0, display: 'flex', gap: 2 }}>
            {work.format === 'Roman' && <span style={tab}>Roman</span>}
            {work.complete && <span style={tab}>Complet</span>}
          </span>
        )}
      </div>
      {list ? (
        <span style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 3 }}>
          <b style={{ fontSize: 16 }}>{work.title}</b>
          <span style={{ fontSize: 13, color: 'var(--muted2)' }}>
            <Parts lead items={[work.genre, `${work.chapterCount} ch.`, work.format === 'Roman' && 'Roman', work.complete && 'Complet']} />
          </span>
        </span>
      ) : (
        <>
          <b style={{ fontSize: 13 }}>{work.title}</b>
          <Parts lead items={[work.genre, `${work.chapterCount} ch.`]} style={{ fontSize: 11, color: 'var(--muted2)' }} />
        </>
      )}
    </Link>
  );
}
