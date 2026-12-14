'use client';

// DR-7 — "Classement" page. Replica of the redesign CLASSEMENT screen (Plateforme - Ecrans, p21):
// ‹ Accueil · CLASSEMENT title + subtitle · category tabs + period pill · ranked list card · rail
// (« Plus fortes hausses » dark card, « Comment ça se compte » card).
// Category tabs (user-requested 2026-07-05): Mangas, Romans, Illustrations, Dessinateurs & Scénaristes
// each rank a different entity type via GET /ranking?category=. URL is the source of truth
// (?category=, "mangas" is the default and needs no param); tabs auto-apply on click.
// Redesign deviations (see the report): the period is a static pill naming the real window (works
// and illustrations rank on all-time likes → « Depuis toujours »; creators on the last 7 days →
// « Cette semaine »), since the API takes no period; « Plus fortes hausses » shows the catalogue's
// week-on-week trending growth (the API has no rank-change data); the subtitle and the « Comment ça
// se compte » text describe the real scoring instead of the redesign's read-based copy.

import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import type { RankingCategory, RankingEntry } from '@encre-et-plume/shared';
import { isRankingCategory } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';
import RankingList from './RankingList';
import './classement.css';
import Parts from '../Parts';

const DEFAULT_CATEGORY: RankingCategory = 'mangas';

const CATEGORY_TABS: { key: RankingCategory; label: string }[] = [
  { key: 'mangas', label: 'Mangas' },
  { key: 'romans', label: 'Romans' },
  { key: 'illustrations', label: 'Illustrations' },
  { key: 'createurs', label: 'Dessinateurs & Scénaristes' },
];

// Row action verb (user-requested polish, 2026-07-05): you can't "read" an illustration or a
// person, so the CTA depends on what the category ranks.
const ACTION_LABELS: Record<RankingCategory, string> = {
  mangas: 'Lire',
  romans: 'Lire',
  illustrations: 'Voir',
  createurs: 'Voir le profil',
};

type ListState = 'loading' | 'ready' | 'empty' | 'error';

function CategoryTabs({ active, onSelect }: { active: RankingCategory; onSelect: (category: RankingCategory) => void }) {
  return (
    <>
      {CATEGORY_TABS.map((tab) => {
        const isActive = tab.key === active;
        return (
          <button
            key={tab.key}
            type="button"
            aria-pressed={isActive}
            onClick={() => onSelect(tab.key)}
            className="ep-chip-toggle"
            style={{
              background: isActive ? 'var(--red)' : 'var(--surface)',
              color: isActive ? '#fff' : 'var(--ink)',
              border: `1px solid ${isActive ? 'var(--red)' : 'var(--line)'}`,
              borderRadius: 4,
              padding: '8px 14px',
              cursor: 'pointer',
              fontWeight: 700,
              fontSize: 13,
              fontFamily: 'inherit',
            }}
          >
            {tab.label}
          </button>
        );
      })}
    </>
  );
}

function SkeletonList() {
  return (
    <div role="status" aria-label="Chargement du classement…" className="ep-skeleton-delayed ep-card" style={{ overflow: 'hidden' }}>
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 16, padding: '14px 18px', borderBottom: '1px solid var(--line)' }}>
          <div style={{ width: 40, height: 40, flex: 'none', borderRadius: 4, background: 'var(--chip)', opacity: 0.6 }} />
          <div style={{ width: 52, height: 70, flex: 'none', borderRadius: 4, background: 'var(--chip)', opacity: 0.6 }} />
          <div style={{ flex: 1, height: 16, borderRadius: 4, background: 'var(--chip)', opacity: 0.6 }} />
        </div>
      ))}
    </div>
  );
}

/** Rail eyebrow (redesign p21): 10px, tracked, uppercase. */
const railEyebrow = { fontSize: 10, letterSpacing: '.16em', textTransform: 'uppercase', fontWeight: 700 } as const;

export default function ClassementClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const categoryParam = searchParams.get('category');
  const active = isRankingCategory(categoryParam) ? categoryParam : DEFAULT_CATEGORY;

  const ranking = useFetchState(() => api.getRankingByCategory(active), [active]);
  const items: RankingEntry[] = ranking.data ?? [];
  const state: ListState =
    ranking.state === 'loading' ? 'loading' : ranking.state === 'error' ? 'error' : items.length === 0 ? 'empty' : 'ready';

  // « Plus fortes hausses »: the catalogue's week-on-week trending growth (works) — only real rises.
  // One failing feed never blanks the list — the card simply hides.
  const trending = useFetchState(api.getCatalogTrending, []);
  const risers = (trending.data ?? []).filter((w) => w.growthPct > 0);

  function selectCategory(category: RankingCategory) {
    router.push(category === DEFAULT_CATEGORY ? '/classement' : `/classement?category=${category}`);
  }

  return (
    <div className="ep-classement" style={{ maxWidth: 1280, margin: '0 auto' }}>
      <div className="ep-classement-head" style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        <Link href="/" style={{ fontSize: 13, fontWeight: 700, color: 'var(--muted2)', textDecoration: 'none', alignSelf: 'flex-start' }}>
          ‹ Accueil
        </Link>
        <h1 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 42, lineHeight: 0.94, textTransform: 'uppercase', margin: 0 }}>
          Classement
        </h1>
        <p style={{ fontSize: 14, color: 'var(--muted)', fontWeight: 500, margin: 0 }}>
          Les œuvres les plus populaires depuis toujours, tous genres confondus.
        </p>
      </div>

      <div className="ep-classement-tabs" style={{ display: 'flex', gap: 7, flexWrap: 'wrap', alignItems: 'center' }}>
        <CategoryTabs active={active} onSelect={selectCategory} />
        <div style={{ flex: '1 1 auto', minWidth: 12 }} />
        <span
          style={{
            borderRadius: 4,
            padding: '8px 14px',
            border: '1px solid var(--ink)',
            background: 'var(--surface)',
            fontSize: 13,
            fontWeight: 700,
            whiteSpace: 'nowrap',
          }}
        >
          {active === 'createurs' ? 'Cette semaine' : 'Depuis toujours'}
        </span>
      </div>

      <div className="ep-classement-body">
        <div aria-live="polite" style={{ flex: 1, minWidth: 0 }}>
          {state === 'loading' && <SkeletonList />}
          {state === 'error' && (
            <div role="alert" className="ep-card" style={{ padding: '30px 18px', textAlign: 'center' }}>
              <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: '0 0 12px' }}>
                Impossible de charger le classement. Veuillez réessayer.
              </p>
              <button type="button" onClick={ranking.retry} className="ep-btn-primary">
                Réessayer
              </button>
            </div>
          )}
          {state === 'empty' && (
            <div className="ep-card" style={{ padding: '30px 18px', textAlign: 'center' }}>
              <p style={{ color: 'var(--muted)', fontSize: 14, margin: 0 }}>Aucune entrée dans ce classement pour l&apos;instant.</p>
            </div>
          )}
          {state === 'ready' && (
            <RankingList key={active} items={items} actionLabel={ACTION_LABELS[active]} creators={active === 'createurs'} />
          )}
        </div>

        <aside className="ep-classement-rail" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {risers.length > 0 && (
            <div style={{ background: 'var(--bar)', color: 'var(--bar-text)', borderRadius: 4, padding: 17, display: 'flex', flexDirection: 'column', gap: 11 }}>
              <div style={{ ...railEyebrow, color: 'var(--red-text)' }}>Plus fortes hausses</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12, lineHeight: 1.45 }}>
                {risers.map((w) => (
                  <Link key={w.id} href={`/oeuvre/${w.slug}`} className="ep-classement-tap" style={{ display: 'block', color: 'inherit', textDecoration: 'none' }}>
                    <Parts items={[w.title, `＋${w.growthPct} %`]} />
                    <br />
                    <span style={{ opacity: 0.7 }}>{w.genre}</span>
                  </Link>
                ))}
              </div>
            </div>
          )}
          <div className="ep-card" style={{ padding: 17, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ ...railEyebrow, color: 'var(--muted2)' }}>Comment ça se compte</div>
            <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.55 }}>
              Œuvres et illustrations sont classées par j&apos;aime, depuis toujours ; les créateurs, par les lectures et
              j&apos;aime des sept derniers jours. Les soutiens ne pèsent pas dans le classement.
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
