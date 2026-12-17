'use client';

// PE-5 — « Tendances » (/espace-editeur/tendances). Inferred story, nothing drawn: the Espace édition head and the shared
// statistics sections (components/stats, also on the admin « Statistiques » page, so the two never diverge).
// Task 34 (owner 2026-12-17, « We need more statistics »): the figures around the two lists.
// Task 36: any period (presets or custom dates), the « Genre » and « Format » filters in the URL, sortable ranked tables
// with « Afficher plus », and the shared SVG chart kit (axes, red on hover and focus). Publishers keep the screen view: the
// CSV exports are the admin page's.
import TrendsSections, { TrendsStatus } from '../stats/TrendsSections';
import TrendsToolbar from '../stats/TrendsToolbar';
import { useTrends, useTrendsQuery } from '../stats/useTrendsQuery';
import './espace-editeur.css';
import '../stats/stats.css';

export default function TrendsClient() {
  const q = useTrendsQuery();
  const t = useTrends(q);
  return (
    <div className="ed-root" style={{ maxWidth: 1280, margin: '0 auto' }}>
      <div className="ed-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
          <h2 className="ed-title">Tendances</h2>
        </div>
      </div>
      <div className="ed-body tr-body" aria-busy={t.feed.state === 'loading'}>
        <TrendsToolbar q={q} />
        <TrendsStatus feed={t.feed} hasData={!!t.data} onReset={q.reset} />
        {t.data && <TrendsSections data={t.data} shown={t.shown} onMore={t.more} filtered={q.genre.length > 0 || !!q.format} />}
      </div>
    </div>
  );
}
