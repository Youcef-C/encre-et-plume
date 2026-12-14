'use client';

// AD-8: « Actualités » section of the admin console: every article (drafts, scheduled, awaiting approval, published,
// unpublished), filterable, newest first, cursor-paginated. Writing and the lifecycle actions live in ArticleEditor.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ARTICLE_ADMIN_STATUSES, NEWS_CATEGORIES, type AdminArticleItem } from '@encre-et-plume/shared';
import { getAdminArticles } from '../../lib/api';
import { ARTICLE_STATUS_LABEL, NEWS_CATEGORY_LABEL } from '../../lib/news';
import { fmtDateTime } from '../../lib/sanctions';
import OnBrandSelect from '../form/OnBrandSelect';
import Parts from '../Parts';

/** `editor`: the verified editor's own articles under /espace-editeur (the API scopes the list to them). */
export default function ArticlesAdmin({ mode = 'staff' }: { mode?: 'staff' | 'editor' }) {
  const base = mode === 'editor' ? '/espace-editeur/actualites' : '/admin/articles';
  const [status, setStatus] = useState('');
  const [category, setCategory] = useState('');
  const [items, setItems] = useState<AdminArticleItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading');
  const [more, setMore] = useState(0);

  useEffect(() => {
    let live = true;
    setPhase('loading');
    getAdminArticles({ status, category })
      .then((r) => live && (setItems(r.items), setCursor(r.nextCursor), setPhase('ready')))
      .catch(() => live && setPhase('error'));
    return () => {
      live = false;
    };
  }, [status, category, more]);

  const loadMore = async () => {
    if (!cursor) return;
    try {
      const r = await getAdminArticles({ status, category, cursor });
      setItems((cur) => [...cur, ...r.items]);
      setCursor(r.nextCursor);
    } catch {
      setPhase('error');
    }
  };

  return (
    <section aria-labelledby="admin-articles-title">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <h2 id="admin-articles-title" className="ep-page-title" style={{ fontSize: 28, margin: 0 }}>
          Actualités
        </h2>
        <Link href={mode === 'editor' ? '/espace-editeur/concours' : `${base}/nouveau`} className="ep-btn-primary" style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, padding: '0 18px', textDecoration: 'none' }}>
          {mode === 'editor' ? 'Choisir un concours' : '＋ Nouvel article'}
        </Link>
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
        <OnBrandSelect aria-label="Filtrer par statut" value={status} onChange={(e) => setStatus(e.target.value)} style={{ minHeight: 44, minWidth: 220 }}>
          <option value="">Tous les statuts</option>
          {ARTICLE_ADMIN_STATUSES.map((s) => (
            <option key={s} value={s}>
              {ARTICLE_STATUS_LABEL[s]}
            </option>
          ))}
        </OnBrandSelect>
        <OnBrandSelect aria-label="Filtrer par catégorie" value={category} onChange={(e) => setCategory(e.target.value)} style={{ minHeight: 44, minWidth: 200 }}>
          <option value="">Toutes les catégories</option>
          {NEWS_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {NEWS_CATEGORY_LABEL[c]}
            </option>
          ))}
        </OnBrandSelect>
      </div>

      {phase === 'error' ? (
        <div className="ep-card" role="alert" style={{ padding: 17 }}>
          <p style={{ color: 'var(--red-text)', fontWeight: 700, margin: '0 0 10px' }}>Impossible de charger les articles.</p>
          <button type="button" className="ep-btn-secondary" onClick={() => setMore((n) => n + 1)} style={{ minHeight: 44, padding: '0 16px' }}>
            Réessayer
          </button>
        </div>
      ) : phase === 'loading' ? (
        <div role="status" aria-busy="true" aria-label="Chargement des articles" className="ep-skeleton-delayed ep-card" style={{ height: 120 }} />
      ) : items.length === 0 ? (
        <div className="ep-card" style={{ padding: 17 }}>
          <p style={{ margin: 0, color: 'var(--muted)', fontWeight: 500 }}>Aucun article</p>
        </div>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {items.map((a) => (
            <li key={a.id}>
              <Link href={`${base}/${a.id}`} className="ep-card" style={{ display: 'block', padding: '12px 16px', textDecoration: 'none', color: 'inherit', minHeight: 44 }}>
                <div style={{ fontWeight: 700, fontSize: 15, overflowWrap: 'anywhere' }}>{a.title}</div>
                <div style={{ fontSize: 13, marginTop: 4 }}>
                  <Parts
                    items={[
                      ARTICLE_STATUS_LABEL[a.status],
                      a.rejected && <b key="r" style={{ color: 'var(--red-text)' }}>Refusé</b>,
                      NEWS_CATEGORY_LABEL[a.category],
                      a.author?.displayName ?? 'Compte supprimé',
                      a.status === 'scheduled' && a.scheduledAt ? `Le ${fmtDateTime(a.scheduledAt)}` : fmtDateTime(a.publishedAt ?? a.updatedAt),
                    ]}
                  />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {cursor && phase === 'ready' && (
        <button type="button" className="ep-btn-secondary" onClick={loadMore} style={{ minHeight: 44, padding: '0 16px', marginTop: 14 }}>
          Voir plus
        </button>
      )}
    </section>
  );
}
