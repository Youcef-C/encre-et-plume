'use client';

// DR-12 / P8 — the profile's published works, drawn as the redesign's « Œuvres publiées » tab: a
// list card of the works, an « Illustrations » grid and a « Collections » row (each with « Tout
// voir » → its own tab). The data is the DR-12 payload — the creator's collections (→ the
// collection Œuvre) and standalone illustrations (→ the illustration). Manga/roman series are not
// listed per creator by the API yet, so the list card holds the collections only.
import Link from 'next/link';
import type { ApiError, ProfileCollectionsResponse } from '@encre-et-plume/shared';
import { apiErrorMessage } from '../lib/apiError';
import type { FetchResult } from '../lib/useFetchState';
import { coverStyle } from '../lib/cover';
import type { ProfileTab } from './ProfileTabs';
import Parts from './Parts';

type View = 'all' | 'illustrations' | 'collections';

// The overview shows two rows of illustrations and one row of collections; « Tout voir » has the rest.
const OVERVIEW_ILLUSTRATIONS = 12;
const OVERVIEW_COLLECTIONS = 4;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export default function ProfileWorks({
  feed,
  view = 'all',
  ownerName,
  onShowTab,
}: {
  feed: FetchResult<ProfileCollectionsResponse>;
  view?: View;
  ownerName: string;
  onShowTab?: (tab: ProfileTab) => void;
}) {
  if (feed.state === 'loading') {
    return (
      <div role="status" aria-label="Chargement des œuvres…" className="ep-skeleton-delayed">
        <div aria-hidden="true" className="pp-list" style={{ height: 120, background: 'var(--chip)', opacity: 0.5 }} />
      </div>
    );
  }

  if (feed.state === 'error') {
    return (
      <div role="alert" className="pp-card" style={{ alignItems: 'center', textAlign: 'center' }}>
        <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: 0 }}>
          {apiErrorMessage(feed.error as ApiError | null, 'Impossible de charger les œuvres.')}
        </p>
        <button type="button" onClick={feed.retry} className="ep-btn-primary">
          Réessayer
        </button>
      </div>
    );
  }

  const collections = feed.data?.collections ?? [];
  const illustrations = feed.data?.illustrations ?? [];

  const illustrationGrid = (items: typeof illustrations) => (
    <ul className="pp-ill-grid">
      {items.map((ill) => (
        <li key={ill.id}>
          <Link href={`/illustration/${ill.id}`} className="pp-ill">
            <span aria-hidden="true" className="pp-ill-thumb" style={coverStyle(ill.id, ill.thumbnail)} />
            <b>{ill.title}</b>
            <span>{ill.categoryLabel}</span>
          </Link>
        </li>
      ))}
    </ul>
  );

  const collectionRow = (items: typeof collections) => (
    <ul className="pp-col-row">
      {items.map((c) => (
        <li key={c.id}>
          <Link href={`/oeuvre/${c.slug}`} className="pp-col">
            <span aria-hidden="true" className="pp-col-cover" style={coverStyle(c.id, c.cover)} />
            <span className="pp-col-body">
              <b>{c.title}</b>
              <span>{ownerName}</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );

  if (view === 'illustrations') {
    return illustrations.length > 0 ? (
      illustrationGrid(illustrations)
    ) : (
      <p className="pp-empty">Aucune illustration publiée pour l&apos;instant.</p>
    );
  }

  if (view === 'collections') {
    return collections.length > 0 ? (
      collectionRow(collections)
    ) : (
      <p className="pp-empty">Aucune collection pour l&apos;instant.</p>
    );
  }

  if (collections.length === 0 && illustrations.length === 0) {
    return <p className="pp-empty">Aucune œuvre publiée pour l&apos;instant.</p>;
  }

  return (
    <>
      {collections.length > 0 && (
        <div className="pp-list">
          {/* « Dernière sortie … » (right of the head) needs a publish date the payload doesn't carry. */}
          <p className="pp-list-head">{plural(collections.length, 'œuvre publiée', 'œuvres publiées')}</p>
          <ul>
            {collections.map((c) => (
              <li key={c.id} className="pp-list-row">
                <span aria-hidden="true" className="pp-list-thumb" style={coverStyle(c.id, c.cover)} />
                <span className="pp-list-text">
                  <b>{c.title}</b>
                  <Parts lead items={['Collection', plural(c.count, 'illustration', 'illustrations')]} />
                </span>
                <Link
                  href={`/oeuvre/${c.slug}`}
                  aria-label={`Ouvrir ${c.title}`}
                  className="ep-btn-compact ep-btn-compact--secondary"
                  style={{ fontSize: 11, padding: '7px 12px', minHeight: 0, textDecoration: 'none', whiteSpace: 'nowrap' }}
                >
                  Ouvrir
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}

      {illustrations.length > 0 && (
        <section className="pp-sec" aria-labelledby="pp-ill-title">
          <div className="pp-sec-head">
            <h2 id="pp-ill-title" className="pp-sec-title">Illustrations</h2>
            <span className="pp-sec-count">{plural(illustrations.length, 'publiée', 'publiées')}</span>
            {onShowTab && (
              <button type="button" className="pp-more" onClick={() => onShowTab('Illustrations')}>
                Tout voir
              </button>
            )}
          </div>
          {illustrationGrid(illustrations.slice(0, OVERVIEW_ILLUSTRATIONS))}
        </section>
      )}

      {collections.length > 0 && (
        <section className="pp-sec" aria-labelledby="pp-col-title">
          <div className="pp-sec-head">
            <h2 id="pp-col-title" className="pp-sec-title">Collections</h2>
            <span className="pp-sec-count">{plural(collections.length, 'publique', 'publiques')}</span>
            {onShowTab && (
              <button type="button" className="pp-more" onClick={() => onShowTab('Collections')}>
                Tout voir
              </button>
            )}
          </div>
          {collectionRow(collections.slice(0, OVERVIEW_COLLECTIONS))}
        </section>
      )}
    </>
  );
}
