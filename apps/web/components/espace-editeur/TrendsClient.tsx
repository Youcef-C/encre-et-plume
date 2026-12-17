'use client';

// PE-5 — « Tendances » (/espace-editeur/tendances). Inferred story, nothing drawn: the Espace édition head
// and the radar's card + hairline row patterns, two ranked lists, a 7 j / 30 j window. Deltas are text with an
// arrow icon (never colour alone).
// Task 34 (owner 2026-12-17, « We need more statistics »): the key figures, reads per day, the genre and format
// shares, new talents, the best rated works and where the talents are, around the two lists. Plain CSS charts on
// the tokens (ink marks, no chart library); every chart has its text: a summary label and a hidden table, or rows
// that carry their own figures.
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  TREND_WINDOWS,
  type TrendDayDto,
  type TrendFigureDto,
  type TrendFigureKey,
  type TrendWindow,
  type TrendsResponse,
} from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { ROLE_LABEL } from '../../lib/calls';
import { ratingLabel } from '../../lib/work';
import { useFetchState } from '../../lib/useFetchState';
import { ArrowUpIcon, BrushIcon, PenNibIcon } from '../icons';
import { dotAvatar } from '../oeuvre/Sidebar';
import Parts from '../Parts';
import './espace-editeur.css';

const noneStyle = { padding: '18px 16px', margin: 0, fontSize: 13, color: 'var(--muted)' } as const;
const titleStyle = { fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 15, textTransform: 'uppercase', margin: 0 } as const;
const smallLabel = { fontSize: 10, letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--muted2)', fontWeight: 700 } as const;
const EMPTY = 'Pas encore assez de données sur cette période.';
const fmt = (n: number) => n.toLocaleString('fr-FR');
const plural = (n: number, one: string, many: string) => `${fmt(n)} ${n > 1 ? many : one}`;
const dayLabel = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' });

const FIGURE_LABEL: Record<TrendFigureKey, string> = {
  reads: 'Lectures',
  works: 'Nouvelles œuvres',
  chapters: 'Nouveaux chapitres',
  reviews: 'Nouveaux avis',
  creators: "Nouveaux comptes d'artistes",
};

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

function Section({ id, title, note, children }: { id: string; title: string; note?: string; children: ReactNode }) {
  return (
    <section className="ep-card ed-main" aria-labelledby={id} style={{ overflow: 'hidden', gap: 0 }}>
      <div style={{ padding: '14px 16px', borderBottom: '2px solid var(--ink)', display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: '4px 12px' }}>
        <h2 id={id} style={titleStyle}>{title}</h2>
        {note && <span style={{ fontSize: 12, color: 'var(--muted2)' }}>{note}</span>}
      </div>
      {children}
    </section>
  );
}

/** « lectures » and « œuvres » take « aucune ». */
const FEMININE = new Set<TrendFigureKey>(['reads', 'works']);

/** The change against the previous window: « +12 % », « −8 % », « 0 % »; under 10 before, the previous value in words
 *  (« contre 4 sur les 7 jours précédents », « contre aucun… »), a percentage on so small a base misleads. Never a dash. */
function Change({ f, days }: { f: TrendFigureDto; days: TrendWindow }) {
  if (f.change === null) {
    return (
      <span style={{ color: 'var(--muted2)' }}>
        contre {f.previous ? <b style={{ color: 'var(--ink)' }}>{fmt(f.previous)}</b> : FEMININE.has(f.key) ? 'aucune' : 'aucun'} sur les {days} jours précédents
      </span>
    );
  }
  const since = `par rapport aux ${days} jours précédents`;
  const n = fmt(Math.abs(f.change));
  const [sign, word] = f.change > 0 ? ['+', 'Plus '] : f.change < 0 ? ['−', 'Moins '] : ['', ''];
  return (
    <span role="group" aria-label={`${word}${n} pour cent ${since}`}>
      <span aria-hidden="true">
        <Parts lead items={[`${sign}${n} %`, since]} />
      </span>
    </span>
  );
}

function KeyFigures({ figures, days }: { figures: TrendFigureDto[]; days: TrendWindow }) {
  return (
    <section aria-labelledby="tr-figures" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <h2 id="tr-figures" style={titleStyle}>Chiffres clés</h2>
      <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 130px), 1fr))', gap: 12, margin: 0 }}>
        {figures.map((f) => (
          <div key={f.key} className="ep-card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
            <dt style={smallLabel}>{FIGURE_LABEL[f.key]}</dt>
            <dd style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <b style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 30, lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>{fmt(f.value)}</b>
              <span style={{ fontSize: 11 }}>
                <Change f={f} days={days} />
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** One bar per day (ink), the same day one window earlier as a dashed outline behind it. */
function DailyReads({ days, w }: { days: TrendDayDto[]; w: TrendWindow }) {
  const total = days.reduce((n, d) => n + d.reads, 0);
  const before = days.reduce((n, d) => n + d.previous, 0);
  if (!total && !before) return <p style={noneStyle}>{EMPTY}</p>;
  const max = Math.max(...days.flatMap((d) => [d.reads, d.previous]));
  const h = (v: number) => (v ? `max(${(v / max) * 100}%, 2px)` : '0');
  const peak = days.reduce((a, b) => (b.reads > a.reads ? b : a));
  const summary =
    `${plural(total, 'lecture', 'lectures')} sur ${w} jours, contre ${fmt(before)} sur les ${w} jours précédents.` +
    (total ? ` Jour le plus lu : ${dayLabel(peak.day)} (${plural(peak.reads, 'lecture', 'lectures')}).` : '');
  const swatch = { width: 10, height: 10, flex: 'none', boxSizing: 'border-box' } as const;
  return (
    <div style={{ padding: 16 }}>
      <div role="img" aria-label={summary} style={{ display: 'flex', gap: days.length > 14 ? 2 : 6, height: 160 }}>
        {days.map((d) => (
          <span key={d.day} data-bar style={{ flex: '1 1 0', minWidth: 0, display: 'grid', gridTemplateRows: '1fr', alignItems: 'end', justifyItems: 'center' }}>
            <span style={{ gridArea: '1 / 1', width: '100%', height: h(d.previous), boxSizing: 'border-box', border: d.previous ? '1px dashed var(--muted2)' : 0, borderBottom: 0 }} />
            <span style={{ gridArea: '1 / 1', width: '60%', height: h(d.reads), background: 'var(--ink)' }} />
          </span>
        ))}
      </div>
      <div aria-hidden="true" style={{ display: 'flex', justifyContent: 'space-between', gap: 12, borderTop: '1px solid var(--line)', paddingTop: 6, fontSize: 11, color: 'var(--muted2)' }}>
        <span>{dayLabel(days[0]!.day)}</span>
        <span>{dayLabel(days[days.length - 1]!.day)}</span>
      </div>
      <div aria-hidden="true" style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 16px', marginTop: 10, fontSize: 12, color: 'var(--muted2)' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <span style={{ ...swatch, background: 'var(--ink)' }} />
          Cette période
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <span style={{ ...swatch, border: '1px dashed var(--muted2)' }} />
          {`Les ${w} jours précédents`}
        </span>
      </div>
      <table className="sr-only">
        <caption>Lectures par jour</caption>
        <thead>
          <tr>
            <th scope="col">Jour</th>
            <th scope="col">Lectures</th>
            <th scope="col">{`${w} jours plus tôt`}</th>
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.day}>
              <th scope="row">{dayLabel(d.day)}</th>
              <td>{fmt(d.reads)}</td>
              <td>{fmt(d.previous)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Horizontal bars whose rows carry their own figures (the text alternative); the track is decoration. */
function BarList({ rows }: { rows: { key: string; name: string; width: number; value: ReactNode }[] }) {
  if (!rows.length) return <p style={noneStyle}>{EMPTY}</p>;
  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      {rows.map((r) => (
        <li key={r.key} className="ed-row" style={{ flexWrap: 'wrap', gap: '6px 12px' }}>
          <span style={{ flex: '1 1 110px', minWidth: 0, fontSize: 14, fontWeight: 700, overflowWrap: 'anywhere' }}>{r.name}</span>
          <span aria-hidden="true" style={{ flex: '2 1 120px', height: 8, background: 'var(--chip)' }}>
            <span style={{ display: 'block', height: '100%', width: `${r.width}%`, background: 'var(--ink)' }} />
          </span>
          <span style={{ fontSize: 13, whiteSpace: 'nowrap' }}>{r.value}</span>
        </li>
      ))}
    </ul>
  );
}

const share = (pct: number, reads: number) => <Parts lead items={[`${fmt(pct)} %`, plural(reads, 'lecture', 'lectures')]} />;

export default function TrendsClient() {
  const [days, setDays] = useState<TrendWindow>(30);
  const feed = useFetchState<TrendsResponse>(() => api.getTrends(days), [days]);
  const d = feed.data;
  const regionMax = Math.max(0, ...(d?.talentRegions.map((r) => r.creators) ?? []));

  return (
    <div className="ed-root" style={{ maxWidth: 1280, margin: '0 auto' }}>
      <div className="ed-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
          <h2 className="ed-title">Tendances</h2>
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
        {d && (
          <>
            <KeyFigures figures={d.keyFigures} days={d.window} />
            <Section id="tr-daily" title="Lectures par jour">
              <DailyReads days={d.dailyReads} w={d.window} />
            </Section>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 420px), 1fr))', gap: 16, alignItems: 'start' }}>
              <Section id="tr-shares" title="Part des lectures par genre">
                <BarList rows={d.genreShares.map((g) => ({ key: g.genre ?? '', name: g.genre ?? 'Autres', width: g.share, value: share(g.share, g.reads) }))} />
              </Section>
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
              <Section id="tr-talents" title="Nouveaux talents">
                {d.newTalents.length === 0 ? (
                  <p style={noneStyle}>{EMPTY}</p>
                ) : (
                  <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                    {d.newTalents.map((t) => {
                      const Icon = t.role === 'dessinateur' ? BrushIcon : PenNibIcon;
                      return (
                        <li key={t.creatorId} className="ed-row tr-row">
                          <span aria-hidden="true" style={dotAvatar(44, t.avatar)} />
                          <span className="tr-id">
                            <Link href={`/${t.slug}`} style={{ fontSize: 14, fontWeight: 700, color: 'inherit' }}>{t.name}</Link>
                            <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12, color: 'var(--muted2)' }}>
                              <span className="tr-chip">
                                <Icon size={13} />
                                {ROLE_LABEL[t.role]}
                              </span>
                              {t.city && <span>{t.city}</span>}
                            </span>
                          </span>
                          <span className="tr-metric" role="group" aria-label={`${plural(t.followersGained, 'nouvel abonnement', 'nouveaux abonnements')} sur ${d.window} jours`}>
                            <span aria-hidden="true" style={smallLabel}>abonnements</span>
                            <b aria-hidden="true" style={{ fontSize: 14 }}>{`+${fmt(t.followersGained)}`}</b>
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </Section>
              <Section id="tr-rated" title="Les mieux notées" note="Sur tous les avis">
                {d.topRated.length === 0 ? (
                  <p style={noneStyle}>{EMPTY}</p>
                ) : (
                  <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                    {d.topRated.map((w) => (
                      <li key={w.workId} className="ed-row" style={{ gap: '6px 12px', justifyContent: 'space-between', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 14, minWidth: 0 }}>
                          <Link href={`/oeuvre/${w.slug}`} style={{ fontWeight: 700, color: 'inherit' }}>{w.title}</Link>{' '}
                          <span style={{ color: 'var(--muted2)', fontSize: 12 }}>{w.genre}</span>
                        </span>
                        <span style={{ fontSize: 14, whiteSpace: 'nowrap' }}>
                          <Parts lead items={[`${ratingLabel(w.average)} / 5`, plural(w.reviews, 'avis', 'avis')]} />
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
              </Section>
              <Section id="tr-regions" title="Où sont les talents" note="En France, à ce jour">
                <BarList
                  rows={d.talentRegions.map((r) => ({
                    key: r.region,
                    name: r.region,
                    width: regionMax ? (r.creators / regionMax) * 100 : 0,
                    value: <Parts peers items={[<><b>{fmt(r.creators)}</b> {r.creators > 1 ? 'artistes' : 'artiste'}</>]} />,
                  }))}
                />
              </Section>
              <Section id="tr-formats" title="Formats">
                <BarList rows={d.formats.map((f) => ({ key: f.format, name: f.format === 'manga' ? 'Manga' : 'Histoire', width: f.share, value: share(f.share, f.reads) }))} />
              </Section>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
