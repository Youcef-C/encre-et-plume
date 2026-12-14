'use client';

// DR-12 FE-3 — Œuvre "Collection" variant (format === 'Illustration(s)'). No drawn frame: reuses the
// redesign P2 hero band + body/aside (oeuvre.css, WorkHero credits) but with no chapters/planches
// branch: the type badge reads "Collection" (substitution of the raw 'Illustration(s)' format), the
// meta is Work.meta ("N illustrations · collection"), the primary CTA is "Voir la galerie" → the
// Galerie filtered to this collection, and the main section is the member grid. Owner (∈ team) sees
// "Gérer la collection".
import BackButton from '../BackButton';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { resolveGenreId, type WorkDetail, type AccountSummary, type ReactionViewerState } from '@encre-et-plume/shared';
import { EMPTY_FILTERS, filtersToQuery } from '../../lib/catalog';
import { coverStyle } from '../../lib/cover';
import { formatLikeCount } from '../../lib/home';
import { useReaction } from '../../lib/useReaction';
import * as api from '../../lib/api';
import { CheckIcon, HeartIcon, PlusIcon } from '../icons';
import { isMatureContent } from '../../lib/mature';
import { FundingGoals, asideCard, asideEyebrow } from './Sidebar';
import ShareReportBox from './ShareReportBox';
import { RevokedBanner } from '../moderation/ContentModeration';
import CollectionGrid from './CollectionGrid';
import { CreditsRow, heroBadge } from './WorkHero';
import { sectionTitle } from './SynopsisBlock';
import './oeuvre.css';
import Parts from '../Parts';

export default function CollectionOeuvre({ work, account }: { work: WorkDetail; account: AccountSummary | null }) {
  const items = work.collectionItems ?? [];
  const count = items.length;
  const isOwner = !!account && work.team.some((m) => m.id === account.id);
  const genreId = resolveGenreId(work.genre);

  // DR-12: a collection IS a Work — its slug is a valid `work` reaction target, so it reuses the exact
  // same like/save toggle grammar as WorkHero (DR-9), hydrating active state from GET /reactions/state.
  const [reactionState, setReactionState] = useState<ReactionViewerState>({ liked: false, saved: false });
  useEffect(() => {
    if (!account) {
      setReactionState({ liked: false, saved: false });
      return;
    }
    let cancelled = false;
    api
      .getReactionState('work', [work.slug])
      .then((state) => {
        if (!cancelled) setReactionState(state[work.slug] ?? { liked: false, saved: false });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [account, work.slug]);

  const like = useReaction({ targetType: 'work', targetId: work.slug, kind: 'like', account, initialActive: reactionState.liked, initialCount: work.likeCount });
  const save = useReaction({ targetType: 'work', targetId: work.slug, kind: 'save', account, initialActive: reactionState.saved, initialCount: work.favoriteCount });

  return (
    <>
      <section className="ep-oeuvre-hero">
        <div className="ep-oeuvre-hero-back">
          <BackButton fallbackHref="/galerie" fallbackLabel="Retour à la galerie" />
        </div>
        <div className="ep-oeuvre-hero-inner">
          <div
            className="ep-oeuvre-cover"
            style={{ aspectRatio: '3 / 4', border: '1px solid var(--line)', borderRadius: 4, overflow: 'hidden', position: 'relative', ...coverStyle(work.id, work.cover) }}
          >
          </div>

          <div className="ep-oeuvre-hero-info" style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
            {/* AD-4: a revoked collection reaches its owner and the staff only; the console restores it. */}
            {work.moderation && <RevokedBanner type="work" moderation={work.moderation} />}
            <div style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' }}>
              <span style={{ ...heroBadge, border: '1px solid var(--red)', background: 'var(--red)', color: '#fff' }}>Collection</span>
              {genreId ? (
                <Link
                  href={`/decouvrir?${filtersToQuery({ ...EMPTY_FILTERS, genre: [genreId] })}`}
                  aria-label={`Filtrer par ${work.genre}`}
                  className="ep-tag-chip"
                  style={heroBadge}
                >
                  {work.genre}
                </Link>
              ) : (
                <span style={heroBadge}>{work.genre}</span>
              )}
            </div>

            <h1 className="ep-oeuvre-title" style={{ fontFamily: 'var(--font-display)', lineHeight: 0.92, textTransform: 'uppercase', margin: 0 }}>
              {work.title}
            </h1>
            <CreditsRow team={work.team} />
            <div style={{ fontSize: 13, color: 'var(--bar-soft)' }}>{work.meta}</div>
            {work.synopsis && (
              <p style={{ fontSize: 14, lineHeight: 1.65, color: 'var(--bar-soft)', margin: 0, maxWidth: 640 }}>{work.synopsis}</p>
            )}

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginTop: 4 }}>
              <Link href={`/galerie?collection=${work.id}`} className="ep-btn-primary" style={{ padding: '12px 22px', textDecoration: 'none' }}>
                Voir la galerie
              </Link>
              <button
                type="button"
                onClick={like.toggle}
                disabled={!!work.moderation} // AD-4: read-only while revoked
                aria-pressed={like.active}
                aria-label={like.active ? "Retirer le j'aime" : "J'aime"}
                className="ep-like-btn ep-oeuvre-ghost"
                style={{ minHeight: 44 }}
              >
                <HeartIcon size={16} filled={like.active} style={{ color: like.active ? 'var(--red)' : undefined }} />
                <b>{formatLikeCount(like.count)}</b> j&apos;aime
              </button>
              <button
                type="button"
                onClick={save.toggle}
                disabled={!!work.moderation}
                aria-pressed={save.active}
                aria-label={save.active ? 'Retirer de ma liste' : 'Ajouter à ma liste'}
                className="ep-oeuvre-ghost"
              >
                {save.active ? <CheckIcon key="check" size={13} className="ep-icon-pop" /> : <PlusIcon key="plus" size={13} className="ep-icon-pop" />}
                {save.active ? 'Dans ma liste' : 'Ma liste'}
              </button>
              {isOwner && (
                <Link href={`/collection/${work.id}/gerer`} className="ep-oeuvre-ghost">
                  Gérer la collection
                </Link>
              )}
            </div>

            {(like.error || save.error) && (
              <p role="alert" style={{ margin: 0, fontSize: 12, color: 'var(--red-text)', fontWeight: 700 }}>
                Une erreur est survenue, réessayez.
              </p>
            )}
          </div>
        </div>
      </section>

      <div className="ep-oeuvre-body">
        <div className="ep-oeuvre-main">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
              <h2 style={sectionTitle}>Illustrations</h2>
              {count > 0 && <Parts lead items={[count, 'tous disponibles']} style={{ fontSize: 12, color: 'var(--muted2)' }} />}
            </div>
            <CollectionGrid items={items} />
          </div>
        </div>

        <aside className="ep-oeuvre-side">
          <div style={asideCard}>
            <div style={{ ...asideEyebrow, marginBottom: 11 }}>Détails</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9, fontSize: 12, color: 'var(--muted)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Type</span>
                <b style={{ color: 'var(--ink)' }}>Collection</b>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Illustrations</span>
                <b style={{ color: 'var(--ink)' }}>{count}</b>
              </div>
              {work.themes.length > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                  <span>Genres</span>
                  <b style={{ color: 'var(--ink)', textAlign: 'right' }}>
                    <Parts peers items={[work.genre, ...work.themes]} />
                  </b>
                </div>
              )}
            </div>
          </div>
          {!work.moderation && <ShareReportBox account={account} workId={work.id} mature={isMatureContent(work.genre, work.hashtags)} />}
          <FundingGoals goals={work.fundingGoals} />
        </aside>
      </div>
    </>
  );
}
