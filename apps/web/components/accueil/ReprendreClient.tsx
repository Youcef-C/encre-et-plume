'use client';

// P26 — « Reprendre la lecture » (/reprendre), what the home's « Tout voir » opens. Replica of the
// redesign section (Plateforme - Ecrans, #p26): ‹ Accueil · title + subtitle · « Trier » · « En
// cours N » chip · table (Œuvre / Où vous en êtes / Dernière lecture / Action) + « Reprendre tout de
// suite » dark card. Signed-in only.
// Data: GET /me/reading-history (paginated, most recent first). Deviations (no data in the API):
// no covers (hatch), no genre/format/chapter count (the meta line shows the chapter title), no
// Terminées / En pause / Chapitre en attente tabs, no « Mangas & romans » filter, no « Chapitres
// parus depuis » / « Cette année » cards, and the row menu keeps only the actions that exist
// (Reprendre, Ouvrir la fiche) — marking read, pausing and removing have no endpoint.
// Sorting is client-side over the loaded pages (« Chapitre en attente » needs data we lack).
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ReadingHistoryEntry } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { useSession } from '../../lib/session';
import { useFetchState } from '../../lib/useFetchState';
import { relativeTime } from '../../lib/notifications';
import { coverStyle } from '../../lib/cover';
import OnBrandSelect from '../form/OnBrandSelect';
import OverflowMenu, { MenuItem } from '../OverflowMenu';
import Parts from '../Parts';
import { ResumeProgressLine, progressPct, resumeHref } from './ContinueReading';
import './accueil.css';

type Sort = 'recent' | 'plus' | 'moins' | 'alpha';

const SORTS: { value: Sort; label: string }[] = [
  { value: 'recent', label: 'Trier : dernière lecture' },
  { value: 'plus', label: 'Trier : le plus avancé' },
  { value: 'moins', label: 'Trier : le moins avancé' },
  { value: 'alpha', label: 'Trier : alphabétique' },
];

/** How far into the series: chapter first, then the share of that chapter read. */
const advance = (e: ReadingHistoryEntry) => e.chapterNumber * 1000 + progressPct(e);

export function sortEntries(items: ReadingHistoryEntry[], sort: Sort): ReadingHistoryEntry[] {
  if (sort === 'recent') return items; // the API order
  const copy = [...items];
  if (sort === 'alpha') return copy.sort((a, b) => a.workTitle.localeCompare(b.workTitle, 'fr'));
  return copy.sort((a, b) => (sort === 'plus' ? advance(b) - advance(a) : advance(a) - advance(b)));
}

const thumb = (e: ReadingHistoryEntry, w: number, h: number): React.CSSProperties => ({ width: w, height: h, ...coverStyle(e.workSlug, null) });

function Row({ entry, shaded }: { entry: ReadingHistoryEntry; shaded: boolean }) {
  const router = useRouter();
  return (
    <li className="rp-row" style={{ background: shaded ? 'var(--surface2)' : undefined }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 }}>
        <span aria-hidden="true" className="acc-thumb" style={thumb(entry, 46, 62)} />
        <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
          <Link href={`/oeuvre/${entry.workSlug}`} className="acc-ellipsis" style={{ fontSize: 15, fontWeight: 700, color: 'inherit', textDecoration: 'none' }}>
            {entry.workTitle}
          </Link>
          {entry.chapterTitle && (
            <span className="acc-ellipsis" style={{ fontSize: 12, color: 'var(--muted2)' }}>
              {entry.chapterTitle}
            </span>
          )}
        </span>
      </span>
      <span className="rp-where" style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
        <ResumeProgressLine entry={entry} color="var(--muted)" />
      </span>
      <span className="rp-when" style={{ fontSize: 12, color: 'var(--muted)' }}>
        {relativeTime(entry.updatedAt)}
      </span>
      <span className="rp-action" style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
        <Link
          href={resumeHref(entry)}
          aria-label={`Reprendre ${entry.workTitle}`}
          className="ep-btn-primary"
          style={{ fontSize: 12, padding: '8px 13px', textDecoration: 'none', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center' }}
        >
          Reprendre
        </Link>
        <OverflowMenu label={`Actions pour ${entry.workTitle}`} width={240}>
          {(close) => (
            <>
              <MenuItem
                onClick={() => {
                  close();
                  router.push(resumeHref(entry));
                }}
              >
                Reprendre où j&apos;en étais
              </MenuItem>
              <MenuItem
                onClick={() => {
                  close();
                  router.push(`/oeuvre/${entry.workSlug}`);
                }}
              >
                Ouvrir la fiche de l&apos;œuvre
              </MenuItem>
            </>
          )}
        </OverflowMenu>
      </span>
    </li>
  );
}

export default function ReprendreClient() {
  const router = useRouter();
  const { account, loading } = useSession();
  const [sort, setSort] = useState<Sort>('recent');
  const [extra, setExtra] = useState<ReadingHistoryEntry[]>([]);
  const [loadedPage, setLoadedPage] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    if (!loading && !account) router.replace('/connexion?next=/reprendre');
  }, [loading, account, router]);

  const first = useFetchState(() => (account ? api.getReadingHistory(1) : Promise.resolve(null)), [account?.id]);

  if (loading || !account) return <div aria-busy="true" style={{ minHeight: 300 }} />;

  const data = first.data;
  const items = sortEntries([...(data?.items ?? []), ...extra], sort);
  const total = data?.total ?? 0;
  const hasMore = !!data && loadedPage < data.totalPages;
  const top = data?.items[0] ?? null;

  async function loadMore() {
    setLoadingMore(true);
    try {
      const next = await api.getReadingHistory(loadedPage + 1);
      setExtra((e) => [...e, ...next.items]);
      setLoadedPage(next.page);
    } catch {
      // ponytail: a failed « voir plus » just leaves the button for another try.
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <div className="rp-page">
      <div className="rp-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
          <Link href="/" className="rp-tap" style={{ fontSize: 13, fontWeight: 700, color: 'var(--muted2)', textDecoration: 'none', alignSelf: 'flex-start' }}>
            ‹ Accueil
          </Link>
          <h1 style={{ fontSize: 42, lineHeight: 0.94, textTransform: 'uppercase', margin: '6px 0 0' }}>Reprendre la lecture</h1>
          <p style={{ fontSize: 14, color: 'var(--muted)', fontWeight: 500, margin: 0 }}>
            Tout ce que vous avez commencé, du plus récemment ouvert au plus ancien.
          </p>
        </div>
        <div style={{ flex: 1 }} />
        <OnBrandSelect aria-label="Trier les lectures" value={sort} onChange={(e) => setSort(e.target.value as Sort)} className="rp-tap" style={{ width: 'auto' }}>
          {SORTS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </OnBrandSelect>
      </div>

      <div style={{ padding: '0 0 18px', display: 'flex', gap: 7, flexWrap: 'wrap', alignItems: 'center', fontSize: 13, fontWeight: 700 }}>
        <span style={{ borderRadius: 4, padding: '8px 14px', background: 'var(--red)', color: '#fff', display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          En cours <span style={{ fontSize: 11, color: 'rgba(255,255,255,.75)' }}>{total}</span>
        </span>
      </div>

      {first.state === 'loading' ? (
        <div role="status" aria-label="Chargement…" className="ep-skeleton-delayed" style={{ height: 320, borderRadius: 4, background: 'var(--surface)', opacity: 0.6 }} />
      ) : first.state === 'error' ? (
        <div role="alert" style={{ padding: '30px 0', textAlign: 'center' }}>
          <p style={{ color: 'var(--red-text)', fontWeight: 600, margin: '0 0 12px' }}>Impossible de charger vos lectures.</p>
          <button type="button" onClick={first.retry} className="ep-btn-primary">
            Réessayer
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="acc-card" style={{ padding: '30px 18px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
          <p style={{ margin: 0, fontSize: 14, color: 'var(--muted)' }}>Rien en cours pour l&apos;instant.</p>
          <Link href="/decouvrir" className="ep-btn-primary" style={{ textDecoration: 'none' }}>
            Découvrir des œuvres
          </Link>
        </div>
      ) : (
        <div className="rp-body">
          <div className="acc-card" style={{ flex: 1, minWidth: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            <div className="rp-row rp-row-head" aria-hidden="true">
              <span>Œuvre</span>
              <span>Où vous en êtes</span>
              <span>Dernière lecture</span>
              <span style={{ textAlign: 'right' }}>Action</span>
            </div>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label="Lectures en cours">
              {items.map((e, i) => (
                <Row key={e.workSlug} entry={e} shaded={i % 2 === 1} />
              ))}
            </ul>
            {hasMore && (
              <button type="button" className="rp-more" onClick={() => void loadMore()} disabled={loadingMore}>
                Voir les {total} séries en cours
              </button>
            )}
          </div>

          {top && (
            <aside className="rp-rail" aria-label="Reprendre tout de suite">
              <div className="acc-resume" style={{ background: 'var(--bar)', color: 'var(--bar-text)', borderRadius: 4, padding: 17, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ fontSize: 10, letterSpacing: '.16em', textTransform: 'uppercase', color: 'var(--red-text)', fontWeight: 700 }}>Reprendre tout de suite</div>
                <div style={{ display: 'flex', gap: 12, alignItems: 'center', minWidth: 0 }}>
                  <span aria-hidden="true" className="acc-thumb" style={thumb(top, 52, 70)} />
                  <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <b className="acc-ellipsis" style={{ fontSize: 14 }}>
                      {top.workTitle}
                    </b>
                    <Parts
                      lead
                      items={[`Ch. ${top.chapterNumber}`, `planche ${top.page} / ${top.totalPages}`]}
                      style={{ fontSize: 11, color: 'var(--bar-dim)' }}
                    />
                  </span>
                </div>
                <Link
                  href={resumeHref(top)}
                  className="ep-btn-primary rp-tap"
                  style={{ justifyContent: 'center', fontSize: 12, padding: 10, textDecoration: 'none' }}
                >
                  Ouvrir le lecteur
                </Link>
              </div>
            </aside>
          )}
        </div>
      )}
    </div>
  );
}
