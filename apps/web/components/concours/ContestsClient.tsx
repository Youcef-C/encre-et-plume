'use client';

// PUB-7: « Concours » list. Open contests first; the closed ones sit below, kept for their results.
import Link from 'next/link';
import * as api from '../../lib/api';
import { deadlineLabel, entryCountLabel } from '../../lib/contests';
import { useFetchState } from '../../lib/useFetchState';
import Parts from '../Parts';
import { richTextPlain } from '../richtext/RichTextView';
import './contests.css';

export default function ContestsClient() {
  const open = useFetchState(() => api.getContests({ status: 'active' }), []);
  const closed = useFetchState(() => api.getContests({ status: 'closed' }), []);

  const section = (title: string, f: typeof open) => {
    if (f.state === 'loading') {
      return <div role="status" aria-label="Chargement des concours…" className="ep-skeleton-delayed ep-card" style={{ height: 96 }} />;
    }
    if (f.state === 'error') {
      return (
        <div role="alert" className="ep-card" style={{ padding: '30px 18px', textAlign: 'center' }}>
          <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: '0 0 12px' }}>Impossible de charger les concours. Veuillez réessayer.</p>
          <button type="button" onClick={f.retry} className="ep-btn-primary">Réessayer</button>
        </div>
      );
    }
    const items = f.data?.items ?? [];
    if (!items.length) {
      return (
        <div className="ep-card" style={{ padding: '30px 18px', textAlign: 'center' }}>
          <p style={{ color: 'var(--muted)', fontSize: 14, margin: 0 }}>Aucun concours</p>
        </div>
      );
    }
    return (
      <ul aria-label={title} style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {items.map((c) => (
          <li key={c.id} className="ep-card ep-contest-item">
            <article style={{ minWidth: 0, flex: 1 }}>
              <h3 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 24, lineHeight: 1.05, textTransform: 'uppercase', margin: '0 0 6px' }}>
                <Link href={`/concours/${c.id}`} className="ep-contest-link">{c.title}</Link>
              </h3>
              {/* AD-8: the description is rich text; the list shows its first lines as plain text. */}
              {c.description && (
                <p style={{ fontSize: 14, color: 'var(--muted)', lineHeight: 1.5, margin: '0 0 8px', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                  {richTextPlain(c.description)}
                </p>
              )}
              <div style={{ fontSize: 13 }}>
                <Parts items={[deadlineLabel(c.deadline), entryCountLabel(c.entryCount)]} />
              </div>
            </article>
            <Link
              href={`/concours/${c.id}`}
              className={c.status === 'active' ? 'ep-btn-primary' : 'ep-btn-secondary'}
              aria-label={`${c.status === 'active' ? 'Participer au concours' : 'Voir le concours'} ${c.title}`}
              style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minHeight: 44, padding: '0 20px', textDecoration: 'none' }}
            >
              {c.status === 'active' ? 'Participer' : 'Voir'}
            </Link>
          </li>
        ))}
      </ul>
    );
  };

  const h2 = { fontSize: 11, fontWeight: 700, letterSpacing: '.1em', textTransform: 'uppercase', color: 'var(--muted2)', margin: '24px 0 10px' } as const;
  return (
    <div style={{ maxWidth: 900, margin: '0 auto', padding: '40px 20px 60px' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginBottom: 18 }}>
        <h1 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 42, lineHeight: 0.94, textTransform: 'uppercase', margin: 0 }}>Concours</h1>
        <p style={{ fontSize: 14, color: 'var(--muted)', fontWeight: 500, margin: 0 }}>Participez avec une œuvre ou une illustration avant la date de clôture.</p>
      </div>
      <h2 style={h2}>En cours</h2>
      {section('Concours en cours', open)}
      <h2 style={h2}>Clôturés</h2>
      {section('Concours clôturés', closed)}
    </div>
  );
}
