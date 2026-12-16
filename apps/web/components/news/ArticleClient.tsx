'use client';

// PUB-8: article page. The body arrives as server-sanitized HTML (AD-8: the rich text allowlist, applied on
// every write); RichTextView is the only place it is injected. The « Concours lié » sidebar shows when the
// article is tied to a contest.
import Link from 'next/link';
import type { NewsArticle } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { formatPublishedDate } from '../../lib/illustration';
import { useFetchState } from '../../lib/useFetchState';
import BackButton from '../BackButton';
import RichTextView from '../richtext/RichTextView';
import Parts from '../Parts';
import { dotAvatar } from '../oeuvre/Sidebar';
import NewsBadge from './NewsBadge';
import './news.css';

export function ContestSidebar({ contest }: { contest: NonNullable<NewsArticle['contest']> }) {
  const detail = [
    contest.theme && `Thème « ${contest.theme} »`,
    contest.endsAt && `Clôture le ${formatPublishedDate(contest.endsAt)}`,
  ].filter(Boolean) as string[];
  return (
    <aside className="ep-news-contest" aria-label="Concours lié">
      <div style={{ background: 'var(--bar)', color: 'var(--bar-text)', padding: 18 }}>
        <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: '.1em', textTransform: 'uppercase', color: 'var(--red-text)' }}>Concours lié</span>
        <div style={{ fontFamily: 'var(--font-display)', fontSize: 24, textTransform: 'uppercase', lineHeight: 1, marginTop: 10 }}>{contest.title}</div>
        {detail.length > 0 && (
          <div style={{ fontSize: 12, marginTop: 8, opacity: 0.8 }}>
            <Parts items={detail} />
          </div>
        )}
      </div>
      <div style={{ padding: 18 }}>
        {contest.prizes.length > 0 && (
          <>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted2)', letterSpacing: '.05em', textTransform: 'uppercase', marginBottom: 10 }}>Récompenses</div>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
              {contest.prizes.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </>
        )}
        <Link href={contest.href} className="ep-btn-primary" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 44, marginTop: 16, textDecoration: 'none' }}>
          Voir le concours →
        </Link>
      </div>
    </aside>
  );
}

export default function ArticleClient({ id }: { id: string }) {
  const { state, data: a, error, retry } = useFetchState(() => api.getNewsArticle(id), [id]);

  const back = <BackButton fallbackHref="/actualites" fallbackLabel="Actualités" />;
  let body: React.ReactNode;
  if (state === 'loading') {
    body = (
      <div role="status" aria-label="Chargement de l’article…" className="ep-skeleton-delayed" style={{ marginTop: 14 }}>
        <div style={{ width: 90, height: 18, borderRadius: 4, background: 'var(--chip)', opacity: 0.6 }} />
        <div style={{ width: '70%', height: 44, borderRadius: 4, background: 'var(--chip)', opacity: 0.6, margin: '14px 0' }} />
        <div style={{ height: 200, borderRadius: 4, background: 'var(--chip)', opacity: 0.6 }} />
      </div>
    );
  } else if (state === 'error' || !a) {
    // 400 = a malformed id (the API validates it as a UUID): the article cannot exist, same page as 404.
    const missing = (error as { statusCode?: number } | null)?.statusCode === 404 || (error as { statusCode?: number } | null)?.statusCode === 400;
    body = missing ? (
      <div style={{ textAlign: 'center', padding: '50px 0' }}>
        <h1 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 'clamp(32px, 6vw, 56px)', textTransform: 'uppercase', margin: '0 0 12px' }}>Article introuvable</h1>
        <p style={{ color: 'var(--ink2)', fontSize: 15, margin: 0 }}>Cet article n’existe pas ou n’est plus publié.</p>
      </div>
    ) : (
      <div role="alert" className="ep-card" style={{ padding: '30px 18px', textAlign: 'center', marginTop: 14 }}>
        <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: '0 0 12px' }}>Impossible de charger l’article. Veuillez réessayer.</p>
        <button type="button" onClick={retry} className="ep-btn-primary">
          Réessayer
        </button>
      </div>
    );
  } else {
    body = (
      <div className={a.contest ? 'ep-news-article ep-news-article--aside' : 'ep-news-article'}>
        <article style={{ minWidth: 0 }}>
          <NewsBadge category={a.category} />
          <h1 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 'clamp(30px, 5vw, 46px)', lineHeight: 1, textTransform: 'uppercase', margin: '14px 0 10px' }}>{a.title}</h1>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, color: 'var(--muted)', marginBottom: 20, flexWrap: 'wrap' }}>
            {a.author && <span aria-hidden="true" style={dotAvatar(28, a.author.avatar)} />}
            <Parts
              lead
              items={[
                ...(a.author ? [a.author.displayName] : []),
                <time key="d" dateTime={a.publishedAt}>{formatPublishedDate(a.publishedAt)}</time>,
                `${a.readMinutes} min de lecture`,
              ]}
            />
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {a.coverImage && <img src={a.coverImage} alt="" className="ep-news-hero" />}
          {/* Sanitized server-side (allowlist), never raw author HTML. */}
          <RichTextView html={a.bodyHtml} />
        </article>
        {a.contest && <ContestSidebar contest={a.contest} />}
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 1100, margin: '0 auto', padding: '40px 20px 60px' }}>
      {back}
      {body}
    </div>
  );
}
