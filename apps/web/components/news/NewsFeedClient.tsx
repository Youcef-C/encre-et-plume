'use client';

// PUB-8: « Actualités » feed. Category chips live in the URL (?category=) and auto-apply; the first
// page loads through useFetchState, « Afficher plus » appends the next pages by cursor.
import { useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { NEWS_CATEGORIES, type NewsCategory, type NewsFeedResponse, type NewsListItem } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { formatPublishedDate } from '../../lib/illustration';
import { NEWS_CATEGORY_LABEL, parseNewsCategory } from '../../lib/news';
import { useFetchState } from '../../lib/useFetchState';
import NewsBadge from './NewsBadge';
import './news.css';

function Feed({ category }: { category: NewsCategory | undefined }) {
  const first = useFetchState(() => api.getNews({ category }), [category]);
  const [more, setMore] = useState<NewsFeedResponse | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);

  if (first.state === 'loading') {
    return (
      <div role="status" aria-label="Chargement des actualités…" className="ep-skeleton-delayed ep-card" style={{ overflow: 'hidden' }}>
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} style={{ padding: '18px 20px', borderBottom: '1px solid var(--line)' }}>
            <div style={{ width: 80, height: 14, borderRadius: 4, background: 'var(--chip)', opacity: 0.6, marginBottom: 10 }} />
            <div style={{ width: '60%', height: 20, borderRadius: 4, background: 'var(--chip)', opacity: 0.6 }} />
          </div>
        ))}
      </div>
    );
  }
  if (first.state === 'error') {
    return (
      <div role="alert" className="ep-card" style={{ padding: '30px 18px', textAlign: 'center' }}>
        <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: '0 0 12px' }}>
          Impossible de charger les actualités. Veuillez réessayer.
        </p>
        <button type="button" onClick={first.retry} className="ep-btn-primary">
          Réessayer
        </button>
      </div>
    );
  }

  const items: NewsListItem[] = [...(first.data?.items ?? []), ...(more?.items ?? [])];
  const nextCursor = more ? more.nextCursor : (first.data?.nextCursor ?? null);
  if (items.length === 0) {
    return (
      <div className="ep-card" style={{ padding: '30px 18px', textAlign: 'center' }}>
        <p style={{ color: 'var(--muted)', fontSize: 14, margin: 0 }}>Aucune actualité</p>
      </div>
    );
  }

  async function loadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    setMoreFailed(false);
    try {
      const page = await api.getNews({ category, cursor: nextCursor });
      setMore((m) => ({ items: [...(m?.items ?? []), ...page.items], nextCursor: page.nextCursor }));
    } catch {
      setMoreFailed(true);
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <>
      <ul className="ep-news-list" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {items.map((a) => (
          <li key={a.id} className="ep-card ep-news-item">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {a.coverImage && <img src={a.coverImage} alt="" className="ep-news-thumb" loading="lazy" />}
            <article style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
                <NewsBadge category={a.category} />
                <time dateTime={a.publishedAt} style={{ fontSize: 12, color: 'var(--muted2)' }}>
                  {formatPublishedDate(a.publishedAt)}
                </time>
              </div>
              <h2 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 24, lineHeight: 1.05, textTransform: 'uppercase', margin: '0 0 6px' }}>
                <Link href={`/actualites/${a.id}`} className="ep-news-title-link">
                  {a.title}
                </Link>
              </h2>
              <p style={{ fontSize: 14, color: 'var(--muted)', lineHeight: 1.5, margin: 0 }}>{a.excerpt}</p>
            </article>
          </li>
        ))}
      </ul>
      {moreFailed && (
        <p role="alert" style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, textAlign: 'center' }}>
          Impossible de charger la suite. Veuillez réessayer.
        </p>
      )}
      {nextCursor && (
        <div style={{ textAlign: 'center', marginTop: 16 }}>
          <button type="button" className="ep-btn-secondary" onClick={loadMore} disabled={loadingMore} style={{ minHeight: 44, padding: '0 22px' }}>
            Afficher plus
          </button>
        </div>
      )}
    </>
  );
}

export default function NewsFeedClient() {
  const router = useRouter();
  const category = parseNewsCategory(useSearchParams().get('category'));
  const select = (c: NewsCategory | undefined) => router.push(c ? `/actualites?category=${c}` : '/actualites');
  const chips: { key: NewsCategory | undefined; label: string }[] = [
    { key: undefined, label: 'Tout' },
    ...NEWS_CATEGORIES.map((key) => ({ key, label: NEWS_CATEGORY_LABEL[key] })),
  ];

  return (
    <div className="ep-news" style={{ maxWidth: 900, margin: '0 auto' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginBottom: 18 }}>
        <h1 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 42, lineHeight: 0.94, textTransform: 'uppercase', margin: 0 }}>
          Actualités
        </h1>
        <p style={{ fontSize: 14, color: 'var(--muted)', fontWeight: 500, margin: 0 }}>
          Concours, événements et titres à chaud de la plateforme.
        </p>
      </div>
      <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', marginBottom: 20 }}>
        {chips.map(({ key, label }) => {
          const on = key === category;
          return (
            <button
              key={label}
              type="button"
              aria-pressed={on}
              onClick={() => select(key)}
              className="ep-chip-toggle"
              style={{
                background: on ? 'var(--red)' : 'var(--surface)',
                color: on ? '#fff' : 'var(--ink)',
                border: `1px solid ${on ? 'var(--red)' : 'var(--line)'}`,
                borderRadius: 4,
                padding: '8px 14px',
                minHeight: 44,
                cursor: 'pointer',
                fontWeight: 700,
                fontSize: 13,
                fontFamily: 'inherit',
              }}
            >
              {label}
            </button>
          );
        })}
      </div>
      <div aria-live="polite">
        <Feed key={category ?? 'tout'} category={category} />
      </div>
    </div>
  );
}
