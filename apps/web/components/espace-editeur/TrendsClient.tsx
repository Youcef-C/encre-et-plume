'use client';

// PE-5 — « Tendances » (/espace-editeur/tendances). Inferred story, nothing drawn: the Espace édition head
// and the radar's card + hairline row patterns, two ranked lists, a 7 j / 30 j window. Deltas are text with an
// arrow icon (never colour alone); the lists are the text alternative, there is no chart.
import { useState } from 'react';
import Link from 'next/link';
import { TREND_WINDOWS, type TrendWindow, type TrendsResponse } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';
import { ArrowUpIcon } from '../icons';
import Parts from '../Parts';
import './espace-editeur.css';

const noneStyle = { padding: '18px 16px', margin: 0, fontSize: 13, color: 'var(--muted)' } as const;
const fmt = (n: number) => n.toLocaleString('fr-FR');

function Delta({ pct, isNew, days }: { pct: number; isNew: boolean; days: TrendWindow }) {
  if (isNew) return <b style={{ fontSize: 14, whiteSpace: 'nowrap' }}>Nouveau</b>;
  return (
    <b role="group" style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 14, whiteSpace: 'nowrap' }} aria-label={`Plus ${pct} pour cent sur ${days} jours`}>
      <span aria-hidden="true" style={{ display: 'inline-flex' }}>
        <ArrowUpIcon size={13} />
      </span>
      <span aria-hidden="true">{fmt(pct)} %</span>
    </b>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section className="ep-card ed-main" aria-labelledby={id} style={{ overflow: 'hidden', gap: 0 }}>
      <div style={{ padding: '14px 16px', borderBottom: '2px solid var(--ink)' }}>
        <h2 id={id} style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 15, textTransform: 'uppercase', margin: 0 }}>{title}</h2>
      </div>
      {children}
    </section>
  );
}

export default function TrendsClient() {
  const [days, setDays] = useState<TrendWindow>(30);
  const feed = useFetchState<TrendsResponse>(() => api.getTrends(days), [days]);
  const d = feed.data;
  const empty = d && d.risingGenres.length === 0 && d.acceleratingTitles.length === 0;

  return (
    <div className="ed-root" style={{ maxWidth: 1280, margin: '0 auto' }}>
      <div className="ed-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
          <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: '.09em', textTransform: 'uppercase', color: 'var(--red-text)' }}>Espace édition</div>
          <h1 className="ed-title">Tendances</h1>
        </div>
        <div className="ed-spacer" />
        <div className="ed-head-actions" role="group" aria-label="Période">
          {TREND_WINDOWS.map((w) => (
            <button
              key={w}
              type="button"
              aria-pressed={w === days}
              onClick={() => setDays(w)}
              className={`${w === days ? 'ep-btn-dark' : 'ep-btn-secondary'} ed-tap`}
              style={{ fontSize: 12, padding: '9px 13px', whiteSpace: 'nowrap' }}
            >
              {w} j
            </button>
          ))}
        </div>
      </div>

      <div className="ed-body" style={{ flexDirection: 'column', gap: 16 }}>
        {feed.state === 'loading' && (
          <ul role="status" aria-label="Chargement des tendances" className="ep-skeleton-delayed" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {[0, 1, 2, 3].map((i) => (
              <li key={i} className="ed-row" style={{ minHeight: 56 }} />
            ))}
          </ul>
        )}
        {feed.state === 'error' && (
          <div role="alert" style={{ padding: '30px 16px', textAlign: 'center' }}>
            <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: '0 0 12px' }}>Impossible de charger les tendances.</p>
            <button type="button" onClick={feed.retry} className="ep-btn-primary">Réessayer</button>
          </div>
        )}
        {empty && (
          <p style={{ padding: '30px 16px', textAlign: 'center', fontSize: 13, color: 'var(--muted)', margin: 0 }}>
            Pas encore assez de données pour dégager des tendances.
          </p>
        )}
        {d && !empty && (
          <>
            <Section id="tr-genres" title="Genres en hausse">
              {d.risingGenres.length === 0 && <p style={noneStyle}>Aucun genre en hausse sur cette période.</p>}
              <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {d.risingGenres.map((g) => (
                  <li key={g.genre} className="ed-row" style={{ gap: 12, justifyContent: 'space-between' }}>
                    <span style={{ fontSize: 14, fontWeight: 700 }}>
                      <Parts lead items={[g.genre, `${fmt(g.reads)} lectures`]} />
                    </span>
                    <Delta pct={g.momentum} isNew={g.isNew} days={d.window} />
                  </li>
                ))}
              </ol>
            </Section>
            <Section id="tr-titles" title="Titres en accélération">
              {d.acceleratingTitles.length === 0 && <p style={noneStyle}>Aucun titre en accélération sur cette période.</p>}
              <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {d.acceleratingTitles.map((t) => (
                  <li key={t.workId} className="ed-row" style={{ gap: 12, justifyContent: 'space-between' }}>
                    <span style={{ fontSize: 14, minWidth: 0 }}>
                      <Link href={`/oeuvre/${t.slug}`} style={{ fontWeight: 700, color: 'inherit' }}>{t.title}</Link>{' '}
                      <span style={{ color: 'var(--muted2)', fontSize: 12 }}>
                        <Parts items={[t.genre, `${fmt(t.reads)} lectures`]} />
                      </span>
                    </span>
                    <Delta pct={t.acceleration} isNew={t.isNew} days={d.window} />
                  </li>
                ))}
              </ol>
            </Section>
          </>
        )}
      </div>
    </div>
  );
}
