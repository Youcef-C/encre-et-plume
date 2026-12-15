'use client';

// F-3 / PUB-3 — the profile « Avis » tab: the person's published reviews, newest first, a page at a time.
// The redesign draws only the tab label (P8), so the panel reuses the profile's list card (.pp-list, the
// « Œuvres publiées » card) and the review line of the work page (« Histoire 4 / 5  Dessin 5 / 5 »).
import { useState } from 'react';
import Link from 'next/link';
import type { ApiError, ProfileReviewItem } from '@encre-et-plume/shared';
import { getProfileReviews } from '../lib/api';
import { apiErrorMessage } from '../lib/apiError';
import { useFetchState } from '../lib/useFetchState';
import { fmtDay } from '../lib/sanctions';
import Parts from './Parts';

export default function ProfileReviews({ slug, ownerName }: { slug: string; ownerName: string }) {
  const feed = useFetchState(() => getProfileReviews(slug), [slug]);
  // Later pages, layered on the first one (a refetch of page 1 starts over).
  const [more, setMore] = useState<{ base: unknown; items: ProfileReviewItem[]; next: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);

  if (feed.state === 'loading') {
    return (
      <div role="status" aria-label="Chargement des avis…" className="ep-skeleton-delayed">
        <div aria-hidden="true" className="pp-list" style={{ height: 120, background: 'var(--chip)', opacity: 0.5 }} />
      </div>
    );
  }
  if (feed.state === 'error' || !feed.data) {
    return (
      <div role="alert" className="pp-card" style={{ alignItems: 'center', textAlign: 'center' }}>
        <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: 0 }}>
          {apiErrorMessage(feed.error as ApiError | null, 'Impossible de charger les avis.')}
        </p>
        <button type="button" onClick={feed.retry} className="ep-btn-primary">
          Réessayer
        </button>
      </div>
    );
  }

  const extra = more?.base === feed.data ? more : null;
  const items = [...feed.data.items, ...(extra?.items ?? [])];
  const next = extra ? extra.next : feed.data.nextCursor;
  if (items.length === 0) return <p className="pp-empty">{ownerName} n&apos;a publié aucun avis pour l&apos;instant.</p>;

  const loadMore = async () => {
    if (!next || loadingMore) return;
    setLoadingMore(true);
    setMoreError(false);
    try {
      const page = await getProfileReviews(slug, next);
      setMore({ base: feed.data, items: [...(extra?.items ?? []), ...page.items], next: page.nextCursor });
    } catch {
      setMoreError(true);
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <section className="pp-list" aria-labelledby="pp-reviews-title">
        <h2 id="pp-reviews-title" className="pp-list-head">
          Avis publiés
        </h2>
        <ul>
          {items.map((r) => (
            <li key={r.id} className="pp-list-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: '4px 12px', flexWrap: 'wrap' }}>
                <Link href={`/oeuvre/${r.work.slug}`} style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)', overflowWrap: 'anywhere' }}>
                  {r.work.title}
                </Link>
                <span style={{ marginLeft: 'auto', fontSize: 11, fontWeight: 700, color: 'var(--red-text)' }}>
                  <Parts items={[`Histoire ${r.storyRating} / 5`, `Dessin ${r.artRating} / 5`]} />
                </span>
              </div>
              {r.text && <p style={{ fontSize: 12, lineHeight: 1.55, color: 'var(--muted)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0 }}>{r.text}</p>}
              <time dateTime={r.createdAt} style={{ fontSize: 11, color: 'var(--muted2)' }}>
                {fmtDay(r.createdAt)}
              </time>
            </li>
          ))}
        </ul>
      </section>
      {moreError && (
        <p role="alert" style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: 0 }}>
          Impossible de charger plus d&apos;avis, réessayez.
        </p>
      )}
      {next && (
        <button type="button" onClick={() => void loadMore()} aria-busy={loadingMore || undefined} className="ep-btn-secondary" style={{ alignSelf: 'center', minHeight: 44, padding: '0 16px', fontSize: 12 }}>
          Voir plus d&apos;avis
        </button>
      )}
    </div>
  );
}
