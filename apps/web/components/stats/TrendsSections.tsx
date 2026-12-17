'use client';

// PE-5 / Task 34 « Tendances », Task 36: the sections themselves, shared by /espace-editeur/tendances and the admin
// « Statistiques » page so the two can never diverge. Inferred, nothing drawn: the Espace édition card + hairline row
// patterns. Deltas are text with an arrow icon (never colour alone); every chart has its text (a summary, a hidden table, or
// rows that carry their own figures). The admin page passes `exportHref` for the CSV links.
import type { ReactNode } from 'react';
import Link from 'next/link';
import type { TrendExportList, TrendFigureDto, TrendFigureKey, TrendsResponse } from '@encre-et-plume/shared';
import type { FetchResult } from '../../lib/useFetchState';
import { ROLE_LABEL } from '../../lib/calls';
import { ratingLabel } from '../../lib/work';
import { ArrowUpIcon, BrushIcon, DownloadIcon, PenNibIcon } from '../icons';
import Parts from '../Parts';
import { HBarList, VBarChart, crossesYear, dayLabel } from './charts';
import RankTable from './RankTable';
import type { RankList } from './useTrendsQuery';
import '../espace-editeur/espace-editeur.css';
import './stats.css';

const titleStyle = { fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 15, textTransform: 'uppercase', margin: 0 } as const;
const smallLabel = { fontSize: 10, letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--muted2)', fontWeight: 700 } as const;
const EMPTY = 'Pas encore assez de données sur cette période.';
const fmt = (n: number) => n.toLocaleString('fr-FR');
export const plural = (n: number, one: string, many: string) => `${fmt(n)} ${n > 1 ? many : one}`;
const reads = (n: number) => plural(n, 'lecture', 'lectures');

const FIGURE_LABEL: Record<TrendFigureKey, string> = {
  reads: 'Lectures',
  works: 'Nouvelles œuvres',
  chapters: 'Nouveaux chapitres',
  reviews: 'Nouveaux avis',
  creators: "Nouveaux comptes d'artistes",
};

function Delta({ pct, isNew, days }: { pct: number; isNew: boolean; days: number }) {
  if (isNew) return <b style={{ fontSize: 13, whiteSpace: 'nowrap' }}>Nouveau</b>;
  return (
    <b role="group" style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 13, whiteSpace: 'nowrap' }} aria-label={`Plus ${pct} pour cent sur ${days} jours`}>
      <span aria-hidden="true" style={{ display: 'inline-flex' }}>
        <ArrowUpIcon size={13} />
      </span>
      <span aria-hidden="true">{fmt(pct)} %</span>
    </b>
  );
}

/** The level of the sections' titles: 3 under the Tendances page's h2, 4 under the admin page's h3 parts. */
export type HeadingLevel = 3 | 4;

/** A card with its title (2px ink rule under it), an optional note and an action (the admin CSV link). */
export function Section({ id, title, note, action, level = 3, children }: { id: string; title: string; note?: string; action?: ReactNode; level?: HeadingLevel; children: ReactNode }) {
  const H = `h${level}` as const;
  return (
    <section className="ep-card ed-main" aria-labelledby={id} style={{ overflow: 'hidden', gap: 0 }}>
      <div className="st-head">
        <H id={id} style={titleStyle}>{title}</H>
        {note && <span className="st-note">{note}</span>}
        {action}
      </div>
      {children}
    </section>
  );
}

/** « lectures » and « œuvres » take « aucune ». */
const FEMININE = new Set<TrendFigureKey>(['reads', 'works']);

/** The change against the previous period: « +12 % », « −8 % », « 0 % »; under 10 before, the previous value in words
 *  (« contre 4 sur les 7 jours précédents », « contre aucun… »), a percentage on so small a base misleads. Never a dash. */
function Change({ f, days }: { f: TrendFigureDto; days: number }) {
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

function KeyFigures({ figures, days, filtered, level }: { figures: TrendFigureDto[]; days: number; filtered: boolean; level: HeadingLevel }) {
  const H = `h${level}` as const;
  return (
    <section aria-labelledby="tr-figures" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <H id="tr-figures" style={titleStyle}>Chiffres clés</H>
      <dl className="tr-kpis">
        {figures.map((f) => (
          <div key={f.key} className="ep-card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
            <dt style={smallLabel}>{FIGURE_LABEL[f.key]}</dt>
            <dd style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <b style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 'clamp(24px, 2.4vw, 30px)', lineHeight: 1, fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>{fmt(f.value)}</b>
              <span style={{ fontSize: 11 }}>
                <Change f={f} days={days} />
              </span>
              {/* An account opened has no work: the « Genre » and « Format » filters cannot narrow it. */}
              {filtered && f.key === 'creators' && <span className="st-note">{"Genre et format ne s'appliquent pas à ce chiffre."}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function DailyReads({ data }: { data: TrendsResponse }) {
  const days = data.dailyReads;
  const w = data.period.days;
  const year = crossesYear(data.period);
  const total = days.reduce((n, d) => n + d.reads, 0);
  const before = days.reduce((n, d) => n + d.previous, 0);
  const peak = days.reduce((a, b) => (b.reads > a.reads ? b : a), days[0]!);
  const summary =
    `${reads(total)} sur ${w} jours, contre ${fmt(before)} sur les ${w} jours précédents.` +
    (total ? ` Jour le plus lu : ${dayLabel(peak.day, year)} (${reads(peak.reads)}).` : '');
  // All zero: the chart says « Pas encore assez de données » itself, keeping the summary and the table.
  return (
    <VBarChart
      bars={days.map((d) => ({ key: d.day, label: dayLabel(d.day, year), value: d.reads, previous: d.previous }))}
      unit={reads}
      previousLabel="période précédente"
      summary={summary}
      caption="Lectures par jour"
      headers={['Jour', 'Lectures', `${w} jours plus tôt`]}
    />
  );
}

/** The skeleton while nothing is on screen yet, or the terminal error: a refused query (a hand-edited URL) offers the reset
 *  and says why, anything else a retry. */
export function TrendsStatus({ feed, hasData, onReset }: { feed: FetchResult<TrendsResponse>; hasData: boolean; onReset: () => void }) {
  if (feed.state === 'loading' && !hasData) {
    return (
      <ul role="status" aria-label="Chargement des tendances" className="ep-skeleton-delayed" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {[0, 1, 2, 3].map((i) => (
          <li key={i} className="ed-row" style={{ minHeight: 56 }} />
        ))}
      </ul>
    );
  }
  if (feed.state !== 'error') return null;
  const e = feed.error as { statusCode?: number; message?: unknown } | null;
  const bad = e?.statusCode === 400;
  return (
    <div role="alert" style={{ padding: '30px 16px', textAlign: 'center' }}>
      <p style={{ color: 'var(--red-text)', fontWeight: 700, fontSize: 13, margin: '0 0 8px' }}>{bad ? 'Ces filtres ne sont pas valides.' : 'Impossible de charger les tendances.'}</p>
      {bad && typeof e?.message === 'string' && <p className="st-note" style={{ margin: '0 0 12px' }}>{e.message}</p>}
      <button type="button" onClick={bad ? onReset : feed.retry} className="ep-btn-primary">
        {bad ? 'Réinitialiser les filtres' : 'Réessayer'}
      </button>
    </div>
  );
}

const share = (pct: number, n: number) => <Parts lead items={[`${fmt(pct)} %`, reads(n)]} />;
const link = (href: string, text: string) => (
  <Link href={href} style={{ fontWeight: 700, color: 'inherit' }}>
    {text}
  </Link>
);

export default function TrendsSections({
  data: d,
  shown,
  onMore,
  filtered,
  exportHref,
  headingLevel: level = 3,
}: {
  /** 3 on the Tendances page (under its h2), 4 on the admin page (under the « Tendances » h3). */
  headingLevel?: HeadingLevel;
  data: TrendsResponse;
  shown: Record<RankList, number>;
  onMore: (list: RankList) => void;
  /** A « Genre » or « Format » filter is on: the figures it cannot narrow say so. */
  filtered: boolean;
  exportHref?: (list: TrendExportList) => string;
}) {
  const w = d.period.days;
  const exp = (list: TrendExportList) =>
    exportHref && (
      <a className="ep-btn-compact ep-btn-compact--secondary st-export st-tap" href={exportHref(list)} download>
        <DownloadIcon size={14} />
        <span>Exporter (CSV)</span>
      </a>
    );
  return (
    <>
      <KeyFigures figures={d.keyFigures} days={w} filtered={filtered} level={level} />
      <Section level={level} id="tr-daily" title="Lectures par jour" action={exp('daily')}>
        <DailyReads data={d} />
      </Section>
      <div className="tr-grid">
        <Section level={level} id="tr-shares" title="Part des lectures par genre">
          {d.genreShares.length ? (
            <HBarList
              caption="Part des lectures par genre"
              headers={['Genre', 'Part des lectures']}
              rows={d.genreShares.map((g) => ({ key: g.genre ?? '', name: g.genre ?? 'Autres', width: g.share, text: share(g.share, g.reads), tip: `${fmt(g.share)} %, ${reads(g.reads)}` }))}
            />
          ) : (
            <p className="st-none">{EMPTY}</p>
          )}
        </Section>
        <Section level={level} id="tr-formats" title="Formats">
          {d.formats.length ? (
            <HBarList
              caption="Formats"
              headers={['Format', 'Part des lectures']}
              rows={d.formats.map((f) => ({ key: f.format, name: f.format === 'manga' ? 'Manga' : 'Histoire', width: f.share, text: share(f.share, f.reads), tip: `${fmt(f.share)} %, ${reads(f.reads)}` }))}
            />
          ) : (
            <p className="st-none">{EMPTY}</p>
          )}
        </Section>
        <Section level={level} id="tr-genres" title="Genres en hausse" action={exp('genres')}>
          <RankTable
            label="Genres en hausse"
            rows={d.risingGenres}
            rowKey={(g) => g.genre}
            initialSort={{ key: 'momentum', dir: 'desc' }}
            shown={shown.genres}
            onMore={() => onMore('genres')}
            empty="Aucun genre en hausse sur cette période."
            columns={[
              { key: 'genre', label: 'Genre', sort: (g) => g.genre, render: (g) => g.genre },
              { key: 'reads', label: 'Lectures', align: 'right', sort: (g) => g.reads, render: (g) => fmt(g.reads) },
              { key: 'momentum', label: 'Évolution', align: 'right', sort: (g) => g.momentum, render: (g) => <Delta pct={g.momentum} isNew={g.isNew} days={w} /> },
            ]}
          />
        </Section>
        <Section level={level} id="tr-titles" title="Titres en accélération" action={exp('titles')}>
          <RankTable
            label="Titres en accélération"
            rows={d.acceleratingTitles}
            rowKey={(t) => t.workId}
            initialSort={{ key: 'acceleration', dir: 'desc' }}
            shown={shown.titles}
            onMore={() => onMore('titles')}
            empty="Aucun titre en accélération sur cette période."
            columns={[
              { key: 'title', label: 'Titre', sort: (t) => t.title, render: (t) => link(`/oeuvre/${t.slug}`, t.title) },
              { key: 'genre', label: 'Genre', sort: (t) => t.genre, render: (t) => t.genre },
              { key: 'reads', label: 'Lectures', align: 'right', sort: (t) => t.reads, render: (t) => fmt(t.reads) },
              { key: 'acceleration', label: 'Accélération', align: 'right', sort: (t) => t.acceleration, render: (t) => <Delta pct={t.acceleration} isNew={t.isNew} days={w} /> },
            ]}
          />
        </Section>
        <Section level={level} id="tr-talents" title="Nouveaux talents" action={exp('talents')}>
          <RankTable
            label="Nouveaux talents"
            rows={d.newTalents}
            rowKey={(t) => t.creatorId}
            initialSort={{ key: 'followers', dir: 'desc' }}
            shown={shown.talents}
            onMore={() => onMore('talents')}
            empty={EMPTY}
            columns={[
              { key: 'name', label: 'Artiste', sort: (t) => t.name, render: (t) => link(`/${t.slug}`, t.name) },
              {
                key: 'role',
                label: 'Rôle',
                sort: (t) => ROLE_LABEL[t.role],
                render: (t) => {
                  const Icon = t.role === 'dessinateur' ? BrushIcon : PenNibIcon;
                  return (
                    <span className="tr-chip">
                      <Icon size={13} />
                      {ROLE_LABEL[t.role]}
                    </span>
                  );
                },
              },
              { key: 'city', label: 'Ville', sort: (t) => t.city ?? '', render: (t) => t.city ?? '' },
              {
                key: 'followers',
                label: 'Abonnements',
                align: 'right',
                sort: (t) => t.followersGained,
                render: (t) => (
                  <b role="group" aria-label={`${plural(t.followersGained, 'nouvel abonnement', 'nouveaux abonnements')} sur ${w} jours`}>
                    <span aria-hidden="true">{`+${fmt(t.followersGained)}`}</span>
                  </b>
                ),
              },
            ]}
          />
        </Section>
        <Section level={level} id="tr-rated" title="Les mieux notées" note="Avis publiés sur la période" action={exp('rated')}>
          <RankTable
            label="Les mieux notées"
            rows={d.topRated}
            rowKey={(r) => r.workId}
            initialSort={{ key: 'average', dir: 'desc' }}
            shown={shown.rated}
            onMore={() => onMore('rated')}
            empty={EMPTY}
            columns={[
              { key: 'title', label: 'Œuvre', sort: (r) => r.title, render: (r) => link(`/oeuvre/${r.slug}`, r.title) },
              { key: 'genre', label: 'Genre', sort: (r) => r.genre, render: (r) => r.genre },
              { key: 'average', label: 'Note', align: 'right', sort: (r) => r.average, render: (r) => `${ratingLabel(r.average)} / 5` },
              { key: 'reviews', label: 'Avis', align: 'right', sort: (r) => r.reviews, render: (r) => fmt(r.reviews) },
            ]}
          />
        </Section>
        {/* A stock (where the creators are today), not a flow: no period to apply. */}
        <Section level={level} id="tr-regions" title="Où sont les talents" note={"En France, à ce jour : la période ne s'applique pas"} action={exp('regions')}>
          <RankTable
            label="Où sont les talents"
            rows={d.talentRegions}
            rowKey={(r) => r.region}
            initialSort={{ key: 'creators', dir: 'desc' }}
            shown={shown.regions}
            onMore={() => onMore('regions')}
            empty={EMPTY}
            columns={[
              { key: 'region', label: 'Région', sort: (r) => r.region, render: (r) => r.region },
              { key: 'creators', label: 'Artistes', align: 'right', sort: (r) => r.creators, render: (r) => plural(r.creators, 'artiste', 'artistes') },
            ]}
          />
        </Section>
      </div>
    </>
  );
}
