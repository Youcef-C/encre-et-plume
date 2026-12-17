'use client';

// MC-4 — "Appels à projets" board (route /appels). Replica of the redesign P5 frame: title + live
// open-call count, "Mes candidatures" / "＋ Poster un appel", the "Poste :" filter row (role chips +
// Genres multi-select + "Tout effacer"), and a 3-col grid of call cards. Filters auto-apply (no
// "Appliquer"). Posting an appeal prepends the returned card without refetch.
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { GENRES, type CreatorRole, type CallCard, type CallsBoardResponse } from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import * as api from '../../lib/api';
import { useInfiniteScroll } from '../../lib/useInfiniteScroll';
import { useFetchState, useOverride } from '../../lib/useFetchState';
import OnBrandMultiSelect from '../form/OnBrandMultiSelect';
import CallBoardCard from './CallBoardCard';
import PostCallModal from './PostCallModal';
import ApplyCallModal from './ApplyCallModal';
import CallDetailModal from './CallDetailModal';
import { toggleChip } from './modalShell';
import './appels.css';
import Parts from '../Parts';

type Status = 'loading' | 'ready' | 'empty' | 'error';

// The redesign's "Poste :" chips (Dessin / Scénario). Its "Lettrage" chip has no backing role.
const ROLE_OPTIONS: { role: CreatorRole; label: string }[] = [
  { role: 'dessinateur', label: 'Dessin' },
  { role: 'scenariste', label: 'Scénario' },
];

const GENRE_OPTIONS = GENRES.map((g) => ({ value: g.id, label: g.fr }));

function SkeletonCard() {
  return (
    <div
      aria-hidden="true"
      className="ep-skeleton-delayed"
      style={{ height: 200, borderRadius: 4, background: 'var(--surface)', opacity: 0.6 }}
    />
  );
}

export default function AppelsClient() {
  const { account, loading: sessionLoading } = useSession();
  const searchParams = useSearchParams();
  const deepLinkCallId = searchParams.get('call');
  const highlightedRef = useRef<string | null>(null);

  const [role, setRole] = useState<CreatorRole | null>(null);
  const [genres, setGenres] = useState<string[]>([]);

  const [posting, setPosting] = useState(false);
  const [applyTarget, setApplyTarget] = useState<CallCard | null>(null);
  const [detailCallId, setDetailCallId] = useState<string | null>(null);

  const filterKey = JSON.stringify({ role, genres });

  // DR-14: the shared hook owns the load; appended pages and the local card edits (post / apply /
  // withdraw) layer on top and are dropped by a refetch.
  const feed = useFetchState(
    () =>
      account
        ? api.getCallsBoard({ status: 'all', page: 1, ...(role ? { role } : {}), ...(genres.length ? { genre: genres } : {}) })
        : Promise.resolve(null),
    [account, filterKey],
  );
  const [board, setBoard] = useOverride<CallsBoardResponse | null>(feed.data);
  // useMemo keeps a stable identity for the deep-link effect's dep list (lint: exhaustive-deps).
  const items: CallCard[] = useMemo(() => board?.items ?? [], [board]);
  const total = board?.total ?? 0;
  const page = board?.page ?? 1;
  const status: Status =
    feed.state === 'loading' ? 'loading' : feed.state === 'error' ? 'error' : items.length === 0 ? 'empty' : 'ready';

  // Subtitle count ("12 appels ouverts · 3 clôturent cette semaine"): the board lists every status,
  // so the open total is its own unfiltered status:'open' query.
  // ponytail: "clôturent cette semaine" is only counted when every open call fits on that first page.
  const openFeed = useFetchState(() => (account ? api.getCallsBoard({ status: 'open' }) : Promise.resolve(null)), [account]);
  const open = openFeed.data;
  const closingThisWeek =
    open && open.items.length >= open.total
      ? open.items.filter((c) => c.closesInDays != null && c.closesInDays <= 7).length
      : 0;

  const setItems = (update: (prev: CallCard[]) => CallCard[]) =>
    setBoard((prev) => (prev ? { ...prev, items: update(prev.items) } : prev));

  async function loadMore() {
    const res = await api.getCallsBoard({
      status: 'all',
      page: page + 1,
      ...(role ? { role } : {}),
      ...(genres.length ? { genre: genres } : {}),
    });
    setBoard((prev) => (prev ? { ...res, items: [...prev.items, ...res.items] } : res));
  }

  const hasMore = status === 'ready' && items.length < total;
  const sentinelRef = useInfiniteScroll(loadMore, hasMore);

  // Single-select "Je cherche" role filter — click the active chip again to clear (same as /trouver).
  function toggleRole(next: CreatorRole) {
    setRole((cur) => (cur === next ? null : next));
  }

  function handleCreated(card: CallCard) {
    setBoard((prev) =>
      prev
        ? { ...prev, items: [card, ...prev.items], total: prev.total + 1 }
        : { items: [card], total: 1, page: 1, pageSize: 1, totalPages: 1 },
    );
  }

  // MC-5: after a successful application, flip that card locally (no refetch) — mark applied and
  // bump its counter so the meta line reads the incremented "N candidatures".
  function handleApplied(callId: string, applicationId: string) {
    setItems((prev) =>
      prev.map((c) =>
        c.id === callId
          ? { ...c, hasApplied: true, myApplicationId: applicationId, applicationCount: c.applicationCount + 1 }
          : c,
      ),
    );
  }

  // MC-6 owner extension: withdraw from the board. On success flip the card back to "Candidater"
  // and decrement its counter locally (mirror of handleApplied, no refetch).
  async function handleWithdraw(callId: string, applicationId: string) {
    await api.withdrawApplication(applicationId);
    setItems((prev) =>
      prev.map((c) =>
        c.id === callId
          ? { ...c, hasApplied: false, myApplicationId: null, applicationCount: Math.max(0, c.applicationCount - 1) }
          : c,
      ),
    );
  }

  // Deep link from "Mes candidatures" (/appels?call=<id>): once the board is loaded, scroll the
  // matching card into view, flash an accent outline (~2s), and move focus for keyboard users.
  // ponytail: highlights only when the call is on the loaded page — a call-detail page is the upgrade path.
  useEffect(() => {
    if (status !== 'ready' || !deepLinkCallId || highlightedRef.current === deepLinkCallId) return;
    if (!items.some((c) => c.id === deepLinkCallId)) return;
    const el = document.getElementById(`call-${deepLinkCallId}`);
    if (!el) return;
    highlightedRef.current = deepLinkCallId;
    el.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    el.focus({ preventScroll: true });
    el.style.outline = '1px solid var(--red)';
    // MC-4X (F4): the deep link also opens the detail modal for that call.
    setDetailCallId(deepLinkCallId);
    const t = setTimeout(() => {
      el.style.outline = '';
    }, 2000);
    return () => clearTimeout(t);
  }, [status, deepLinkCallId, items]);

  if (sessionLoading) {
    return <div aria-busy="true" style={{ minHeight: 300 }} />;
  }

  if (!account) {
    return (
      <div style={{ maxWidth: 640, margin: '60px auto', padding: '0 20px', textAlign: 'center' }}>
        <h1 className="ap-title" style={{ marginBottom: 10 }}>
          Appels à projets
        </h1>
        <p style={{ color: 'var(--muted)', fontSize: 14, marginBottom: 20 }}>Connectez-vous pour parcourir les appels à projets.</p>
        <Link href="/connexion?redirect=/appels" className="ep-btn-primary" style={{ display: 'inline-block', textDecoration: 'none' }}>
          Se connecter
        </Link>
      </div>
    );
  }

  return (
    <div className="ap-page">
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 16, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <h1 className="ap-title">Appels à projets</h1>
          {open && (
            <div style={{ fontSize: 14, color: 'var(--muted)' }}>
              <Parts
                peers
                items={[
                  <>
                    <b>{open.total}</b> {open.total > 1 ? 'appels ouverts' : 'appel ouvert'}
                  </>,
                  closingThisWeek > 0 && (
                    <>
                      <b>{closingThisWeek}</b> {closingThisWeek > 1 ? 'clôturent' : 'clôture'} cette semaine
                    </>
                  ),
                ]}
              />
            </div>
          )}
        </div>
        <div style={{ flex: 1 }} />
        <Link
          href="/mes-candidatures"
          className="ep-btn-secondary ap-tap"
          style={{ fontSize: 12, padding: '9px 13px', textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}
        >
          Mes candidatures
        </Link>
        {account?.role !== 'editor' && (
          <button
            type="button"
            onClick={() => setPosting(true)}
            className="ep-btn-primary ap-tap"
            style={{ fontSize: 12, padding: '10px 15px' }}
          >
            ＋ Poster un appel
          </button>
        )}
      </div>

      {/* Filter row — auto-applies on change. Genres is the approved multi-select deviation. */}
      <div role="group" aria-label="Poste :" style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13, fontWeight: 700 }}>Poste :</span>
        <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
          {ROLE_OPTIONS.map(({ role: r, label }) => (
            <button
              key={r}
              type="button"
              aria-pressed={role === r}
              onClick={() => toggleRole(r)}
              className="ap-tap"
              style={toggleChip(role === r)}
            >
              {label}
            </button>
          ))}
        </div>
        <span aria-hidden="true" className="ap-divider" />
        <OnBrandMultiSelect label="Genres" options={GENRE_OPTIONS} values={genres} onChange={setGenres} />
        <div style={{ flex: 1 }} />
        <button
          type="button"
          onClick={() => {
            setRole(null);
            setGenres([]);
          }}
          className="ap-tap"
          style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', background: 'none', border: 'none', cursor: 'pointer', padding: '6px 0', fontFamily: 'inherit' }}
        >
          Tout effacer
        </button>
      </div>

      {status === 'loading' && (
        <div role="status" aria-label="Chargement des appels…" className="ap-grid">
          {Array.from({ length: 6 }).map((_, i) => (
            <SkeletonCard key={i} />
          ))}
        </div>
      )}

      {status === 'error' && (
        <div role="alert" style={{ padding: '20px 0' }}>
          <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, marginBottom: 12 }}>
            Impossible de charger les appels à projets.
          </p>
          <button type="button" onClick={feed.retry} className="ep-btn-primary">
            Réessayer
          </button>
        </div>
      )}

      {status === 'empty' && <p style={{ color: 'var(--muted)', fontSize: 14, padding: '20px 0', margin: 0 }}>Aucun appel pour ces filtres.</p>}

      {status === 'ready' && (
        <>
          <div className="ap-grid">
            {items.map((c) => (
              <CallBoardCard
                key={c.id}
                call={c}
                onCandidater={() => setApplyTarget(c)}
                onVoirDetail={() => setDetailCallId(c.id)}
                onWithdraw={(applicationId) => handleWithdraw(c.id, applicationId)}
              />
            ))}
          </div>
          {items.length < total && (
            <div style={{ textAlign: 'center' }}>
              {/* Auto-load sentinel — fires loadMore on scroll; the button stays as a fallback. */}
              <div ref={sentinelRef} aria-hidden="true" style={{ height: 1 }} />
              <button type="button" onClick={loadMore} className="ep-btn-secondary">
                Charger plus
              </button>
            </div>
          )}
        </>
      )}

      {posting && account?.role !== 'editor' && <PostCallModal onClose={() => setPosting(false)} onCreated={handleCreated} />}

      {detailCallId && (
        <CallDetailModal
          callId={detailCallId}
          onClose={() => setDetailCallId(null)}
          onCandidater={(c) => {
            setDetailCallId(null);
            setApplyTarget(c);
          }}
          // Round 3: owner edit/delete on the board's own detail modal — refetch the board list.
          onChanged={feed.retry}
          onDeleted={() => {
            setDetailCallId(null);
            feed.retry();
          }}
        />
      )}

      {applyTarget && (
        <ApplyCallModal call={applyTarget} onClose={() => setApplyTarget(null)} onApplied={handleApplied} />
      )}
    </div>
  );
}
