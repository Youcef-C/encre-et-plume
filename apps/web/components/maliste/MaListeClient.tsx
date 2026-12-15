'use client';

// DR-8 — "Ma liste & coups de cœur" (route /ma-liste). Redesign P9b (Plateforme - Ecrans #p9b): eyebrow
// « Compte › Ma liste », title + counts line, « Trier » menu, the two tabs on a 2px ink rule (accessible
// tablist), then per-tab sections (« Œuvres · N », « Illustrations enregistrées · N ») in a 6-up grid and
// the « À reprendre » rail. Deviations (no data in the API): no « Nouveaux chapitres » card, no « Mise à
// jour récente » sort, no right-click case menu (only « Retirer » has an endpoint — the ✕ tag does it);
// the redesign's explanatory « Retirer une œuvre laisse sa case… » card is a note, not UI — the undo cell
// itself is drawn in place.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { ListItemDto, LikedWorkDto, LikedIllustrationDto } from '@encre-et-plume/shared';
import { WORK_FORMAT_ILLUSTRATIONS } from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import * as api from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';
import OnBrandSelect from '../form/OnBrandSelect';
import ListCard from './ListCard';
import LikeCard from './LikeCard';
import IllustrationListCard from './IllustrationListCard';
import './maliste.css';
import Parts from '../Parts';

type PanelState = 'loading' | 'ready' | 'error';
type TabKey = 'liste' | 'likes';

const TABS: { key: TabKey; id: string }[] = [
  { key: 'liste', id: 'liste' },
  { key: 'likes', id: 'likes' },
];

const UNDO_WINDOW_MS = 5000;

type Sort = 'recent' | 'progress' | 'alpha';
const SORTS: { value: Sort; label: string }[] = [
  { value: 'recent', label: 'Trier : ajout récent' },
  { value: 'progress', label: 'Trier : progression' },
  { value: 'alpha', label: 'Trier : alphabétique' },
];

// Client-side sort over the loaded rows. « Ajout récent » is the API order (newest first); rows without
// a progress (illustrations, collections, liked works) keep that order under « Progression ».
function sortRows<T extends { title: string }>(rows: T[], sort: Sort, progress?: (r: T) => number): T[] {
  if (sort === 'alpha') return [...rows].sort((a, b) => a.title.localeCompare(b.title, 'fr'));
  if (sort === 'progress' && progress) return [...rows].sort((a, b) => progress(b) - progress(a));
  return rows;
}

// Optimistic remove + undo, shared by all four removable lists (Ma liste works, Coups de cœur
// works, and now the two illustration sub-lists): flips `pending[id]` on click (grid shows an
// UndoCell in that slot), and either restores it (undo, no API call) or fires the DELETE and
// drops it from state once the window lapses. `// ponytail:` plain timeout-ref map, no server
// "undo" endpoint exists, so undo is purely client-side until the window lapses.
//
// DR-14: the rows themselves are now owned by `useFetchState`, so a lapsed removal records the id in
// a `removed` map the render filters on instead of splicing a local array.
function createOptimisticRemover(opts: {
  setPending: React.Dispatch<React.SetStateAction<Record<string, true>>>;
  timers: React.MutableRefObject<Record<string, ReturnType<typeof setTimeout>>>;
  setRemoved: React.Dispatch<React.SetStateAction<Record<string, true>>>;
  remove: (id: string) => Promise<unknown>;
}) {
  const { setPending, timers, setRemoved, remove } = opts;

  function request(id: string) {
    setPending((p) => ({ ...p, [id]: true }));
    timers.current[id] = setTimeout(() => {
      remove(id).catch(() => {});
      setRemoved((r) => ({ ...r, [id]: true }));
      setPending((p) => {
        const next = { ...p };
        delete next[id];
        return next;
      });
      delete timers.current[id];
    }, UNDO_WINDOW_MS);
  }

  function undo(id: string) {
    clearTimeout(timers.current[id]);
    delete timers.current[id];
    setPending((p) => {
      const next = { ...p };
      delete next[id];
      return next;
    });
  }

  return { request, undo };
}

function SkeletonGrid() {
  return (
    <div className="ep-ml-grid" role="status" aria-label="Chargement…">
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} aria-hidden="true" className="ep-skeleton-delayed ep-ml-cover" style={{ background: 'var(--surface2)' }} />
      ))}
    </div>
  );
}

function ErrorRetry({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="ep-card" style={{ padding: '28px 16px', textAlign: 'center' }}>
      <p style={{ color: 'var(--red-text)', fontSize: 13, fontWeight: 700, margin: '0 0 12px' }}>{message}</p>
      <button type="button" onClick={onRetry} className="ep-btn-primary">
        Réessayer
      </button>
    </div>
  );
}

function EmptyState() {
  return (
    <div className="ep-card" style={{ padding: '30px 16px', textAlign: 'center' }}>
      <p style={{ color: 'var(--muted)', fontSize: 14, margin: 0 }}>Votre liste est vide</p>
    </div>
  );
}

// DR-12: a labelled sub-section — real landmark (<section aria-labelledby> + <h2 id>). Used for the
// per-tab split into "Œuvres" / "Collections" / "Illustrations"; only rendered when non-empty.
function ListSection({
  id,
  title,
  count,
  children,
}: {
  id: string;
  title: string;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="ep-ml-section">
      <h2 id={id} className="ep-ml-label">
        <Parts lead items={[title, count]} />
      </h2>
      <div className="ep-ml-grid">{children}</div>
    </section>
  );
}

// The redesign's dashed « Retiré de votre liste / Annuler » cell, in the removed card's slot.
function UndoCell({ onUndo, square = false }: { onUndo: () => void; square?: boolean }) {
  return (
    <div className={square ? 'ep-ml-undo ep-ml-cover--square' : 'ep-ml-undo'}>
      <span>Retiré de votre liste</span>
      <button type="button" onClick={onUndo} className="ep-ml-undo-btn">
        Annuler
      </button>
    </div>
  );
}

export default function MaListeClient() {
  const { account, loading: sessionLoading } = useSession();
  const [tab, setTab] = useState<TabKey>('liste');
  const [sort, setSort] = useState<Sort>('recent');
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // DR-14: one shared hook per feed — a transient failure keeps the tab's skeleton and retries.
  const listFeed = useFetchState(() => (account ? api.getMyList() : Promise.resolve(null)), [account]);
  const likesFeed = useFetchState(() => (account ? api.getMyLikes() : Promise.resolve(null)), [account]);
  // Illustrations sub-section (DR-8/DR-9 addendum): saved illustrations join the "Ma liste" tab,
  // liked illustrations join "Coups de cœur" — separate fetch/state, combined readiness/count
  // with the matching work list so loading/error/empty stay a single per-tab experience.
  const savedIllustrationsFeed = useFetchState(
    () => (account ? api.getSavedIllustrations() : Promise.resolve(null)),
    [account],
  );
  const likedIllustrationsFeed = useFetchState(
    () => (account ? api.getLikedIllustrations() : Promise.resolve(null)),
    [account],
  );
  // « À reprendre » rail: the most recent reading positions (first history page).
  const historyFeed = useFetchState(() => (account ? api.getReadingHistory(1) : Promise.resolve(null)), [account]);

  const listState: PanelState = listFeed.state;
  const likesState: PanelState = likesFeed.state;
  const savedIllustrationsState: PanelState = savedIllustrationsFeed.state;
  const likedIllustrationsState: PanelState = likedIllustrationsFeed.state;

  const [listRemoved, setListRemoved] = useState<Record<string, true>>({});
  const [likesRemoved, setLikesRemoved] = useState<Record<string, true>>({});
  const [savedIllustrationsRemoved, setSavedIllustrationsRemoved] = useState<Record<string, true>>({});
  const [likedIllustrationsRemoved, setLikedIllustrationsRemoved] = useState<Record<string, true>>({});

  const list: ListItemDto[] = (listFeed.data ?? []).filter((r) => !listRemoved[r.slug]);
  const likes: LikedWorkDto[] = (likesFeed.data ?? []).filter((r) => !likesRemoved[r.slug]);
  const savedIllustrations: LikedIllustrationDto[] = (savedIllustrationsFeed.data ?? []).filter(
    (r) => !savedIllustrationsRemoved[r.id],
  );
  const likedIllustrations: LikedIllustrationDto[] = (likedIllustrationsFeed.data ?? []).filter(
    (r) => !likedIllustrationsRemoved[r.id],
  );

  const [pending, setPending] = useState<Record<string, true>>({});
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const [likesPending, setLikesPending] = useState<Record<string, true>>({});
  const likeTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const [savedIllustrationsPending, setSavedIllustrationsPending] = useState<Record<string, true>>({});
  const savedIllustrationsTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const [likedIllustrationsPending, setLikedIllustrationsPending] = useState<Record<string, true>>({});
  const likedIllustrationsTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  useEffect(
    () => () => {
      Object.values(timers.current).forEach(clearTimeout);
      Object.values(likeTimers.current).forEach(clearTimeout);
      Object.values(savedIllustrationsTimers.current).forEach(clearTimeout);
      Object.values(likedIllustrationsTimers.current).forEach(clearTimeout);
    },
    [],
  );

  // DR-9 FE7: re-pointed from the removed `DELETE /me/list/:slug` to the counter-aware
  // `DELETE /reactions/save` (B5) — the single unsave implementation. The two illustration
  // removers (coordinator follow-up) reuse the exact same optimistic-remove/undo logic instead
  // of duplicating it, just parameterized on id shape + which reaction endpoint to call.
  const listRemover = createOptimisticRemover({
    setPending,
    timers,
    setRemoved: setListRemoved,
    remove: (slug) => api.unsaveReaction({ targetType: 'work', targetId: slug }),
  });
  const likesRemover = createOptimisticRemover({
    setPending: setLikesPending,
    timers: likeTimers,
    setRemoved: setLikesRemoved,
    remove: (slug) => api.unlikeReaction({ targetType: 'work', targetId: slug }),
  });
  const savedIllustrationsRemover = createOptimisticRemover({
    setPending: setSavedIllustrationsPending,
    timers: savedIllustrationsTimers,
    setRemoved: setSavedIllustrationsRemoved,
    remove: (id) => api.unsaveReaction({ targetType: 'illustration', targetId: id }),
  });
  const likedIllustrationsRemover = createOptimisticRemover({
    setPending: setLikedIllustrationsPending,
    timers: likedIllustrationsTimers,
    setRemoved: setLikedIllustrationsRemoved,
    remove: (id) => api.unlikeReaction({ targetType: 'illustration', targetId: id }),
  });

  function handleTabKeyDown(e: React.KeyboardEvent, idx: number) {
    let next = idx;
    if (e.key === 'ArrowRight') next = (idx + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = TABS.length - 1;
    else return;
    e.preventDefault();
    setTab(TABS[next].key);
    tabRefs.current[next]?.focus();
  }

  if (sessionLoading) {
    return <div aria-busy="true" style={{ minHeight: 300 }} />;
  }

  if (!account) {
    return (
      <div style={{ maxWidth: 640, margin: '60px auto', padding: '0 20px', textAlign: 'center' }}>
        <h1 className="ep-page-title" style={{ marginBottom: 10 }}>Ma liste &amp; coups de cœur</h1>
        <p style={{ color: 'var(--muted)', fontSize: 15, marginBottom: 20 }}>
          Connectez-vous pour retrouver votre liste et vos coups de cœur.
        </p>
        <Link href="/connexion?redirect=/ma-liste" className="ep-btn-primary" style={{ display: 'inline-block', textDecoration: 'none' }}>
          Se connecter
        </Link>
      </div>
    );
  }

  const visibleList = list.filter((r) => !pending[r.slug]);
  const visibleLikes = likes.filter((r) => !likesPending[r.slug]);
  const visibleSavedIllustrations = savedIllustrations.filter((r) => !savedIllustrationsPending[r.id]);
  const visibleLikedIllustrations = likedIllustrations.filter((r) => !likedIllustrationsPending[r.id]);

  // DR-12: split each tab's works into "Œuvres" and "Collections" (a collection is a Work with
  // format 'Illustration(s)'). Both stay `ListItemDto`/`LikedWorkDto`, so the same optimistic
  // remover + pending map + tab count cover them — only the section + card treatment differs.
  // « Progression » only exists on Ma liste; the Coups de cœur tab falls back to « ajout récent ».
  const effectiveSort: Sort = tab === 'likes' && sort === 'progress' ? 'recent' : sort;
  const isCollectionWork = (r: { format: string }) => r.format === WORK_FORMAT_ILLUSTRATIONS;
  const listWorks = sortRows(list.filter((r) => !isCollectionWork(r)), effectiveSort, (r) => r.progressPercent);
  const listCollections = sortRows(list.filter(isCollectionWork), effectiveSort);
  const likeWorks = sortRows(likes.filter((r) => !isCollectionWork(r)), effectiveSort);
  const likeCollections = sortRows(likes.filter(isCollectionWork), effectiveSort);
  const sortedSavedIllustrations = sortRows(savedIllustrations, effectiveSort);
  const sortedLikedIllustrations = sortRows(likedIllustrations, effectiveSort);
  // Section counts follow the tab badge: cards waiting in their undo window no longer count.
  const live = <T,>(rows: T[], pend: Record<string, true>, key: (r: T) => string) => rows.filter((r) => !pend[key(r)]).length;

  const listCount = visibleList.length + visibleSavedIllustrations.length;
  const likesCount = visibleLikes.length + visibleLikedIllustrations.length;

  // « À reprendre »: reading positions of works in Ma liste, minus a finished last chapter.
  const savedBySlug = new Map((listFeed.data ?? []).map((r) => [r.slug, r]));
  const resume = (historyFeed.data?.items ?? [])
    .filter((e) => {
      const saved = savedBySlug.get(e.workSlug);
      return saved && !(e.chapterNumber >= saved.totalChapters && e.page >= e.totalPages);
    })
    .slice(0, 3);

  // A tab's readiness/loading/error combines its work-list fetch with its illustrations fetch —
  // one skeleton, one error+retry, one empty state per tab, not two independently-flickering ones.
  const listPanelLoading = listState === 'loading' || savedIllustrationsState === 'loading';
  const listPanelError = listState === 'error' || savedIllustrationsState === 'error';
  const listPanelReady = listState === 'ready' && savedIllustrationsState === 'ready';

  const likesPanelLoading = likesState === 'loading' || likedIllustrationsState === 'loading';
  const likesPanelError = likesState === 'error' || likedIllustrationsState === 'error';
  const likesPanelReady = likesState === 'ready' && likedIllustrationsState === 'ready';

  function retryList() {
    listFeed.retry();
    savedIllustrationsFeed.retry();
  }

  function retryLikes() {
    likesFeed.retry();
    likedIllustrationsFeed.retry();
  }

  const ready = listPanelReady && likesPanelReady;
  const sortOptions = tab === 'likes' ? SORTS.filter((o) => o.value !== 'progress') : SORTS;

  return (
    <div className="ep-maliste" style={{ maxWidth: 1280, margin: '0 auto' }}>
      <div className="ep-ml-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
          <div className="ep-eyebrow">Compte › Ma liste</div>
          <h1 className="ep-page-title">Ma liste &amp; coups de cœur</h1>
          {ready && (
            <div style={{ fontSize: 14, color: 'var(--muted)' }}>
              <Parts
                peers
                items={[
                  <>
                    <b>{listCount}</b> {listCount > 1 ? 'œuvres suivies' : 'œuvre suivie'}
                  </>,
                  <>
                    <b>{likesCount}</b> {likesCount > 1 ? 'coups de cœur' : 'coup de cœur'}
                  </>,
                ]}
              />
            </div>
          )}
        </div>
        <div style={{ flex: 1 }} />
        <OnBrandSelect aria-label="Trier" value={effectiveSort} onChange={(e) => setSort(e.target.value as Sort)} style={{ width: 'auto' }}>
          {sortOptions.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </OnBrandSelect>
      </div>

      <div role="tablist" aria-label="Ma liste et coups de cœur" className="ep-ml-tabs">
        {TABS.map((t, i) => {
          const isActive = tab === t.key;
          const isListTab = t.key === 'liste';
          const tabReady = isListTab ? listPanelReady : likesPanelReady;
          return (
            <button
              key={t.key}
              role="tab"
              id={`tab-${t.id}`}
              aria-selected={isActive}
              aria-controls={`tabpanel-${t.id}`}
              tabIndex={isActive ? 0 : -1}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              onKeyDown={(e) => handleTabKeyDown(e, i)}
              onClick={() => setTab(t.key)}
              type="button"
              className="ep-ml-tab"
              style={{
                borderBottom: isActive ? '3px solid var(--red)' : '3px solid transparent',
                color: isActive ? 'var(--ink)' : 'var(--muted)',
              }}
            >
              {isListTab ? 'Ma liste ' : 'Coups de cœur '}
              {tabReady && (
                <span
                  className="ep-ml-tab-count"
                  style={isListTab ? { background: 'var(--ink)', color: 'var(--paper)' } : { background: 'var(--red)', color: '#fff' }}
                >
                  {isListTab ? listCount : likesCount}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="ep-ml-body">
        {tab === 'liste' && (
          <div id="tabpanel-liste" role="tabpanel" aria-labelledby="tab-liste" className="ep-ml-main">
            {listPanelLoading && <SkeletonGrid />}
            {listPanelError && <ErrorRetry message="Impossible de charger votre liste." onRetry={retryList} />}
            {listPanelReady && list.length === 0 && savedIllustrations.length === 0 && <EmptyState />}
            {listPanelReady && listWorks.length > 0 && (
              <ListSection id="liste-oeuvres" title="Œuvres" count={live(listWorks, pending, (r) => r.slug)}>
                {listWorks.map((item) =>
                  pending[item.slug] ? (
                    <UndoCell key={item.slug} onUndo={() => listRemover.undo(item.slug)} />
                  ) : (
                    <ListCard key={item.slug} item={item} onRemove={listRemover.request} />
                  ),
                )}
              </ListSection>
            )}
            {listPanelReady && listCollections.length > 0 && (
              <ListSection id="liste-collections" title="Collections" count={live(listCollections, pending, (r) => r.slug)}>
                {listCollections.map((item) =>
                  pending[item.slug] ? (
                    <UndoCell key={item.slug} onUndo={() => listRemover.undo(item.slug)} />
                  ) : (
                    <ListCard key={item.slug} item={item} onRemove={listRemover.request} />
                  ),
                )}
              </ListSection>
            )}
            {listPanelReady && savedIllustrations.length > 0 && (
              <ListSection
                id="liste-illustrations"
                title="Illustrations enregistrées"
                count={visibleSavedIllustrations.length}
              >
                {sortedSavedIllustrations.map((item) =>
                  savedIllustrationsPending[item.id] ? (
                    <UndoCell key={item.id} square onUndo={() => savedIllustrationsRemover.undo(item.id)} />
                  ) : (
                    <IllustrationListCard key={item.id} item={item} onRemove={savedIllustrationsRemover.request} />
                  ),
                )}
              </ListSection>
            )}
          </div>
        )}

        {tab === 'likes' && (
          <div id="tabpanel-likes" role="tabpanel" aria-labelledby="tab-likes" className="ep-ml-main">
            {likesPanelLoading && <SkeletonGrid />}
            {likesPanelError && <ErrorRetry message="Impossible de charger vos coups de cœur." onRetry={retryLikes} />}
            {likesPanelReady && likes.length === 0 && likedIllustrations.length === 0 && <EmptyState />}
            {likesPanelReady && likeWorks.length > 0 && (
              <ListSection id="likes-oeuvres" title="Œuvres" count={live(likeWorks, likesPending, (r) => r.slug)}>
                {likeWorks.map((item) =>
                  likesPending[item.slug] ? (
                    <UndoCell key={item.slug} onUndo={() => likesRemover.undo(item.slug)} />
                  ) : (
                    <LikeCard key={item.slug} item={item} onRemove={likesRemover.request} />
                  ),
                )}
              </ListSection>
            )}
            {likesPanelReady && likeCollections.length > 0 && (
              <ListSection id="likes-collections" title="Collections" count={live(likeCollections, likesPending, (r) => r.slug)}>
                {likeCollections.map((item) =>
                  likesPending[item.slug] ? (
                    <UndoCell key={item.slug} onUndo={() => likesRemover.undo(item.slug)} />
                  ) : (
                    <LikeCard key={item.slug} item={item} onRemove={likesRemover.request} />
                  ),
                )}
              </ListSection>
            )}
            {likesPanelReady && likedIllustrations.length > 0 && (
              <ListSection id="likes-illustrations" title="Illustrations" count={visibleLikedIllustrations.length}>
                {sortedLikedIllustrations.map((item) =>
                  likedIllustrationsPending[item.id] ? (
                    <UndoCell key={item.id} square onUndo={() => likedIllustrationsRemover.undo(item.id)} />
                  ) : (
                    <IllustrationListCard key={item.id} item={item} onRemove={likedIllustrationsRemover.request} showLikes />
                  ),
                )}
              </ListSection>
            )}
          </div>
        )}

        {resume.length > 0 && (
          <aside className="ep-ml-aside">
            <section aria-labelledby="ml-reprendre" className="ep-ml-resume">
              <h2 id="ml-reprendre" className="ep-ml-label" style={{ color: 'var(--red-text)' }}>
                À reprendre
              </h2>
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 11, fontSize: 12, lineHeight: 1.45 }}>
                {resume.map((e) => (
                  <li key={e.workSlug}>
                    <Link href={`/lecteur/${e.workSlug}?chapitre=${e.chapterNumber}&page=${e.page}`} className="ep-ml-resume-link">
                      <b>{e.workTitle}</b>
                      <br />
                      <span className="ep-ml-resume-sub">
                        Ch. {e.chapterNumber}, planche {e.page} sur {e.totalPages}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          </aside>
        )}
      </div>
    </div>
  );
}
