// 4A — rail « Classement · cette semaine ». Replica of the redesign Accueil rail (Studio - Directions,
// #4a): Anton head over a 2px ink rule, rows « 01 » · title · week-on-week delta (red when it rises,
// grey when flat or falling), « Voir le classement complet ».
// Data: GET /home/trending-this-week — the only weekly ranking with a real delta (growthPct). It
// returns the top 4 (the redesign draws 7).
import Link from 'next/link';
import type { TrendingWork } from '@encre-et-plume/shared';

function delta(pct: number): { label: string; up: boolean } {
  if (pct > 0) return { label: `＋${pct} %`, up: true };
  if (pct < 0) return { label: `−${Math.abs(pct)} %`, up: false };
  return { label: '–', up: false };
}

export default function RankingSidebar({ items }: { items: TrendingWork[] }) {
  return (
    <section aria-labelledby="acc-rank-title" className="acc-card" style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
      <div style={{ padding: '14px 15px', borderBottom: '2px solid var(--ink)', display: 'flex', alignItems: 'baseline', gap: 10 }}>
        <h2 id="acc-rank-title" style={{ fontSize: 19, textTransform: 'uppercase', margin: 0, lineHeight: 1.2 }}>
          Classement
        </h2>
        <span style={{ fontSize: 11, color: 'var(--muted2)' }}>cette semaine</span>
      </div>
      {items.length === 0 ? (
        <p style={{ padding: '12px 15px', margin: 0, fontSize: 13, color: 'var(--muted)', borderBottom: '1px solid var(--line)' }}>
          Aucun classement pour l&apos;instant.
        </p>
      ) : (
        <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {items.map((item) => {
            const d = delta(item.growthPct);
            return (
              <li key={item.id}>
                <Link href={`/oeuvre/${item.slug}`} className="acc-rank-row">
                  <span
                    aria-hidden="true"
                    style={{ fontFamily: 'var(--font-display)', fontSize: 19, width: 24, flex: 'none', color: item.rank <= 3 ? 'var(--ink)' : 'var(--muted2)' }}
                  >
                    {String(item.rank).padStart(2, '0')}
                  </span>
                  <b className="acc-ellipsis" style={{ flex: 1, fontSize: 13 }}>
                    <span className="sr-only">{item.rank}. </span>
                    {item.title}
                  </b>
                  <span style={{ fontSize: 12, fontWeight: d.up ? 700 : 400, color: d.up ? 'var(--red-text)' : 'var(--muted2)', flex: 'none' }}>
                    <span aria-hidden="true">{d.label}</span>
                    <span className="sr-only">{item.growthPct === 0 ? 'stable' : `${item.growthPct} % sur la semaine`}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ol>
      )}
      <Link href="/classement" className="acc-rank-more">
        Voir le classement complet
      </Link>
    </section>
  );
}
