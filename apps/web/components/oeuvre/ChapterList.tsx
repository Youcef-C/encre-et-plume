'use client';

// DR-3 FE-4 — Collapsible paginated chapter list. Replica of the redesign P2 « Chapitres »: one
// surface card of zebra rows (thumb · title · planches · date · Lire →), « Voir les N chapitres »
// as its last row, and an « Ordre inverse » toggle that reads the list newest-first.
import { useState } from 'react';
import Link from 'next/link';
import type { WorkChapterDto, WorkChaptersResponse } from '@encre-et-plume/shared';
import { WORK_CHAPTER_PREVIEW } from '@encre-et-plume/shared';
import { getWorkChapters } from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';
import { coverStyle } from '../../lib/cover';
import { chapterDateLabel } from '../../lib/work';
import { sectionTitle } from './SynopsisBlock';
import Parts from '../Parts';

const NEW_FOR_MS = 7 * 24 * 3600 * 1000;
const muted2: React.CSSProperties = { fontSize: 12, color: 'var(--muted2)' };

function ChapterRow({ slug, chapter, zebra }: { slug: string; chapter: WorkChapterDto; zebra: boolean }) {
  // « NOUVEAU » = published within the last 7 days (derived from the real publish date).
  const isNew = Date.now() - Date.parse(chapter.publishedAt) < NEW_FOR_MS;
  return (
    <Link
      href={`/lecteur/${slug}?chapitre=${chapter.number}`}
      className="ep-oeuvre-chap-row"
      style={{
        padding: '12px 16px',
        borderBottom: '1px solid var(--line)',
        fontSize: 13,
        color: 'inherit',
        textDecoration: 'none',
        background: zebra ? 'var(--surface2)' : undefined,
      }}
    >
      <span
        aria-hidden="true"
        style={{ width: 36, height: 48, border: '1px solid var(--line)', borderRadius: 4, ...coverStyle(chapter.id, null) }}
      />
      <span style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <b>
          <Parts items={[`Ch. ${chapter.number}`, chapter.title]} />
        </b>
        {isNew && (
          <span style={{ fontSize: 9, fontWeight: 700, background: 'var(--red)', color: '#fff', padding: '2px 6px', borderRadius: 4 }}>
            NOUVEAU
          </span>
        )}
      </span>
      <span style={muted2}>
        {chapter.plancheCount} planche{chapter.plancheCount > 1 ? 's' : ''}
      </span>
      <span style={muted2}>{chapterDateLabel(chapter.publishedAt)}</span>
      <span style={{ textAlign: 'right', fontSize: 13, fontWeight: 700, color: 'var(--red-text)' }}>Lire →</span>
    </Link>
  );
}

/** Every page after the first, in order. ponytail: sequential page fetches; an "all chapters" endpoint if a series ever reaches hundreds. */
async function remainingChapters(slug: string, first: WorkChaptersResponse): Promise<WorkChapterDto[]> {
  const extra: WorkChapterDto[] = [];
  for (let p = first.page, tp = first.totalPages; p < tp; ) {
    const next = await getWorkChapters(slug, p + 1);
    extra.push(...next.items);
    p = next.page;
    tp = next.totalPages;
  }
  return extra;
}

export default function ChapterList({ slug, initialData }: { slug: string; initialData: WorkChaptersResponse }) {
  const total = initialData.total;
  const [expanded, setExpanded] = useState(false);
  const [reversed, setReversed] = useState(false);
  // Expanding AND reading newest-first both need every chapter: the remaining pages load once, through the
  // DR-14 hook (a transient failure keeps the skeleton and retries on its own).
  const [wantAll, setWantAll] = useState(false);
  const rest = useFetchState(() => (wantAll ? remainingChapters(slug, initialData) : Promise.resolve([])), [slug, wantAll]);
  const loadingMore = wantAll && rest.state === 'loading';

  if (total === 0) return null;

  const items = rest.data?.length ? [...initialData.items, ...rest.data] : initialData.items;

  function toggleExpanded() {
    setExpanded((e) => !e);
    setWantAll(true);
  }

  function toggleReversed() {
    setReversed((r) => !r);
    setWantAll(true);
  }

  const ordered = reversed ? [...items].reverse() : items;
  const visible = expanded ? ordered : ordered.slice(0, WORK_CHAPTER_PREVIEW);
  const showToggle = total > WORK_CHAPTER_PREVIEW;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
        <h2 style={sectionTitle}>Chapitres</h2>
        <span style={muted2}>
          {total} publié{total > 1 ? 's' : ''}
        </span>
        <span style={{ flex: 1 }} />
        <button
          type="button"
          onClick={toggleReversed}
          aria-pressed={reversed}
          className="ep-oeuvre-tap"
          style={{
            fontSize: 12,
            fontWeight: 700,
            color: reversed ? 'var(--ink)' : 'var(--muted)',
            background: 'none',
            border: 'none',
            padding: 0,
            cursor: 'pointer',
            fontFamily: 'inherit',
          }}
        >
          Ordre inverse
        </button>
      </div>
      <div style={{ background: 'var(--surface)', borderRadius: 4, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
        {visible.map((chapter, i) => (
          <ChapterRow key={chapter.id} slug={slug} chapter={chapter} zebra={i % 2 === 1} />
        ))}
        {loadingMore && (
          <div role="status" aria-label="Chargement des chapitres…" className="ep-skeleton-delayed">
            {[0, 1].map((i) => (
              <div
                key={i}
                aria-hidden="true"
                style={{ height: 73, borderBottom: '1px solid var(--line)', background: 'repeating-linear-gradient(45deg,var(--hatch) 0 2px,transparent 2px 7px)' }}
              />
            ))}
          </div>
        )}
        {wantAll && rest.state === 'error' && (
          <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '12px 16px', borderBottom: '1px solid var(--line)' }}>
            <span style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13 }}>Impossible de charger les chapitres.</span>
            <button type="button" onClick={rest.retry} className="ep-btn-secondary" style={{ minHeight: 44, padding: '0 16px', fontSize: 12 }}>
              Réessayer
            </button>
          </div>
        )}
        {showToggle && (
          <button
            type="button"
            onClick={toggleExpanded}
            aria-expanded={expanded}
            style={{
              textAlign: 'left',
              padding: '12px 16px',
              minHeight: 44,
              fontSize: 13,
              fontWeight: 700,
              color: 'var(--muted)',
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              fontFamily: 'inherit',
            }}
          >
            {expanded ? 'Réduire' : `Voir les ${total} chapitres`}
          </button>
        )}
      </div>
    </div>
  );
}
