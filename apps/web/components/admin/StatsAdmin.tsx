'use client';

// AD-7: « Statistiques » section of the admin console. Read-only metric cards (label + value pairs, never
// colour-only), the registered-to-publishing funnel, the F-23 rollup per day, and the 2026-08-05 addendum: top genres,
// publications per day and per type, the interaction rate of the most read works.
// Task 36 (owner 2026-12-17): an admin sees at least everything a publisher sees. The Tendances part renders the very
// sections of /espace-editeur/tendances (components/stats), with the same period and filters in the URL, plus the CSV
// exports; it reads GET /admin/stats/trends, the same data in the `admin` scope (fix 2: 18+ and withdrawn works count). The platform part follows the period where its data has a date (audience, publications,
// genres read, the funnel as the cohort of accounts opened in the period); the headline counts and the most read works
// are lifetime figures and say so. The audience per day and the funnel are charts from the shared kit.
import Link from 'next/link';
import { useRef, type ReactNode } from 'react';
import { TREND_WINDOWS, addDays, type AdminStats, type TrendPeriod } from '@encre-et-plume/shared';
import { getAdminStats, getAdminTrends, trendsExportUrl } from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';
import { HBarList, VBarChart, crossesYear, dayLabel } from '../stats/charts';
import TrendsSections, { Section, TrendsStatus, plural } from '../stats/TrendsSections';
import TrendsToolbar from '../stats/TrendsToolbar';
import { useTrends, useTrendsQuery } from '../stats/useTrendsQuery';
import '../stats/stats.css';

const nf = new Intl.NumberFormat('fr-FR');
const nf1 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
const pctOf = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0);
const sum = (s: AdminStats, k: 'visits' | 'uniques' | 'reads' | 'signups') => s.series.reduce((n, d) => n + d[k], 0);
const longDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
/** « sur 30 jours », « sur 12 mois » for a preset (ending yesterday), else « du 1 déc. 2026 au 10 déc. 2026 ». From the
 *  figures' own period only, so the label always describes the figures under it, even while the next period loads. */
function periodLabel(p: TrendPeriod) {
  const preset = (TREND_WINDOWS as readonly number[]).includes(p.days) && p.to === addDays(new Date().toISOString().slice(0, 10), -1);
  return preset ? (p.days === 365 ? 'sur 12 mois' : `sur ${p.days} jours`) : `du ${longDay(p.from)} au ${longDay(p.to)}`;
}

function Card({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="ep-card" style={{ padding: '14px 16px', minWidth: 0 }}>
      <dt style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.12em', color: 'var(--muted2)' }}>{label}</dt>
      <dd style={{ margin: '6px 0 0' }}>
        <span style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(28px, 3vw, 40px)', lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>{value}</span>
        {hint && <span style={{ display: 'block', marginTop: 4, fontSize: 12, color: 'var(--muted)' }}>{hint}</span>}
      </dd>
    </div>
  );
}

const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 160px), 1fr))', gap: 12, margin: 0 } as const;
const part = { fontSize: 20, margin: '8px 0 0' } as const;
const sub = { fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.12em', color: 'var(--muted2)', margin: '14px 16px 0' } as const;
const th = { padding: '10px 14px', textAlign: 'right', fontWeight: 700, fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.14em', color: 'var(--muted2)', whiteSpace: 'nowrap' } as const;
const td = { padding: '10px 14px', textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } as const;
const pad = { padding: 16, display: 'flex', flexDirection: 'column', gap: 16 } as const;

function Platform({ s, filtered }: { s: AdminStats; filtered: boolean }) {
  const label = periodLabel(s.period);
  const year = crossesYear(s.period);
  const day = (d: string) => dayLabel(d, year);
  const f = s.funnel;
  const step = (key: string, name: string, n: number) => ({
    key,
    name,
    width: pctOf(n, f.registered),
    text: key === 'registered' ? plural(n, 'compte', 'comptes') : `${nf.format(n)} (${pctOf(n, f.registered)} %)`,
    tip: key === 'registered' ? plural(n, 'compte ouvert', 'comptes ouverts') : `${plural(n, 'compte', 'comptes')}, ${pctOf(n, f.registered)} % des comptes ouverts`,
  });
  const daily = (k: 'visits' | 'uniques' | 'reads', title: string, one: string, many: string) => (
    <div>
      <h5 style={sub}>{title}</h5>
      <VBarChart
        bars={s.series.map((d) => ({ key: d.day, label: day(d.day), value: d[k] }))}
        unit={(n) => plural(n, one, many)}
        summary={`${plural(sum(s, k), one, many)} ${label}`}
        caption={title}
        headers={['Jour', many.charAt(0).toUpperCase() + many.slice(1)]}
        height={120}
      />
    </div>
  );
  const active = s.publications.filter((d) => d.works + d.chapters + d.illustrations > 0).reverse();

  return (
    <>
      <dl aria-label="Chiffres clés de la plateforme" className="tr-kpis">
        <Card label="Comptes" value={nf.format(s.users)} />
        <Card label="Œuvres publiées" value={nf.format(s.works)} />
        <Card label="Lectures depuis le lancement" value={nf.format(s.reads)} />
        <Card label="Concours actifs" value={nf.format(s.contestsActive)} />
        <Card label="Signalements ouverts" value={nf.format(s.reports.open)} hint={`${nf.format(s.reports.resolved)} résolus`} />
      </dl>
      <p className="st-note" style={{ margin: '-6px 0 0' }}>{"Chiffres à ce jour : la période ne s'applique pas."}</p>
      {filtered && (
        <p className="st-note" style={{ margin: 0 }}>
          Genre et format filtrent les lectures, les genres et les œuvres les plus lus, pas les visites, les inscriptions, les publications ni les comptes.
        </p>
      )}

      <Section level={4} id="adm-audience" title={`Audience ${label}`}>
        <div style={{ ...pad, paddingBottom: 0 }}>
          <dl aria-label={`Audience ${label}`} style={grid}>
            <Card label="Visites" value={nf.format(sum(s, 'visits'))} />
            <Card label="Visites uniques (somme des jours)" value={nf.format(sum(s, 'uniques'))} />
            <Card label="Lectures" value={nf.format(sum(s, 'reads'))} />
            <Card label="Inscriptions" value={nf.format(sum(s, 'signups'))} hint={s.signupConversion === null ? 'Aucune visite' : `${String(s.signupConversion).replace('.', ',')} % des visites uniques`} />
          </dl>
        </div>
        {daily('visits', 'Visites par jour', 'visite', 'visites')}
        {daily('uniques', 'Visites uniques par jour', 'visite unique', 'visites uniques')}
        {/* The same series as the Tendances « Lectures par jour » (the API reads one source for every « lectures »). */}
        {daily('reads', 'Lectures par jour', 'lecture', 'lectures')}
        <div style={{ overflowX: 'auto', borderTop: '1px solid var(--line)' }}>
          <table aria-label="Les 7 derniers jours" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--ink)' }}>
                <th scope="col" style={{ ...th, textAlign: 'left' }}>Jour</th>
                <th scope="col" style={th}>Visites</th>
                <th scope="col" style={th}>Uniques</th>
                <th scope="col" style={th}>Lectures</th>
                <th scope="col" style={th}>Inscriptions</th>
              </tr>
            </thead>
            <tbody>
              {s.series.slice(-7).reverse().map((d) => (
                <tr key={d.day} style={{ borderBottom: '1px solid var(--line)' }}>
                  <th scope="row" style={{ ...td, textAlign: 'left', fontWeight: 500 }}>{day(d.day)}</th>
                  <td style={td}>{nf.format(d.visits)}</td>
                  <td style={td}>{nf.format(d.uniques)}</td>
                  <td style={td}>{nf.format(d.reads)}</td>
                  <td style={td}>{nf.format(d.signups)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <div className="tr-grid">
        <Section level={4} id="adm-funnel" title="Part des comptes qui publient" note="Comptes ouverts sur la période">
          <HBarList
            caption="Entonnoir des comptes"
            headers={['Étape', 'Comptes']}
            rows={[
              step('registered', 'Comptes ouverts', f.registered),
              step('contributors', 'Contributions', f.contributors),
              step('creators', 'Création', f.creators),
              step('published', 'Publication', f.publishedAuthors),
            ]}
          />
          <dl className="st-defs">
            <dt>Contributions</dt>
            <dd>au moins un commentaire ou un avis</dd>
            <dt>Création</dt>
            <dd>crédit sur une œuvre publiée (chapitres inclus) ou illustration publiée</dd>
            <dt>Publication</dt>
            <dd>avec un crédit sur une œuvre publiée</dd>
          </dl>
        </Section>

        <Section level={4} id="adm-pubs" title={`Publications ${label}`}>
          <div style={pad}>
            <dl aria-label={`Publications ${label}`} style={grid}>
              <Card label="Œuvres" value={nf.format(s.publications.reduce((n, d) => n + d.works, 0))} hint="nouvelles œuvres publiées" />
              <Card label="Chapitres" value={nf.format(s.publications.reduce((n, d) => n + d.chapters, 0))} hint="mis en ligne" />
              <Card label="Illustrations" value={nf.format(s.publications.reduce((n, d) => n + d.illustrations, 0))} hint="publiées" />
            </dl>
          </div>
          {active.length === 0 ? (
            <p className="st-none">{`Aucune publication ${label}.`}</p>
          ) : (
            <div style={{ overflowX: 'auto', borderTop: '1px solid var(--line)' }}>
              <table aria-label="Publications par jour" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ borderBottom: '2px solid var(--ink)' }}>
                    <th scope="col" style={{ ...th, textAlign: 'left' }}>Jour</th>
                    <th scope="col" style={th}>Œuvres</th>
                    <th scope="col" style={th}>Chapitres</th>
                    <th scope="col" style={th}>Illustrations</th>
                  </tr>
                </thead>
                <tbody>
                  {active.map((d) => (
                    <tr key={d.day} style={{ borderBottom: '1px solid var(--line)' }}>
                      <th scope="row" style={{ ...td, textAlign: 'left', fontWeight: 500 }}>{day(d.day)}</th>
                      <td style={td}>{nf.format(d.works)}</td>
                      <td style={td}>{nf.format(d.chapters)}</td>
                      <td style={td}>{nf.format(d.illustrations)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>

        {s.topGenres.length > 0 && (
          <Section level={4} id="adm-genres" title={`Genres les plus lus ${label}`}>
            <div style={{ overflowX: 'auto' }}>
              <table aria-label={`Genres les plus lus ${label}`} style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ borderBottom: '2px solid var(--ink)' }}>
                    <th scope="col" style={{ ...th, textAlign: 'left' }}>Genre</th>
                    <th scope="col" style={th}>Œuvres lues</th>
                    <th scope="col" style={th}>Lectures</th>
                  </tr>
                </thead>
                <tbody>
                  {s.topGenres.map((g) => (
                    <tr key={g.genre} style={{ borderBottom: '1px solid var(--line)' }}>
                      <th scope="row" style={{ ...td, textAlign: 'left', fontWeight: 500 }}>{g.genre}</th>
                      <td style={td}>{nf.format(g.works)}</td>
                      <td style={td}>{nf.format(g.reads)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        )}

        {s.topWorks.length > 0 && (
          <Section level={4} id="adm-top" title={`Œuvres les plus lues ${label}`} note="Lectures et interactions de la période">
            <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {s.topWorks.map((w) => (
                <li key={w.id} style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8, padding: '12px 16px', borderBottom: '1px solid var(--line)' }}>
                  <Link href={`/oeuvre/${w.slug}`} style={{ fontWeight: 700, overflowWrap: 'anywhere' }}>{w.title}</Link>
                  <span style={{ color: 'var(--muted)', fontSize: 13 }}>
                    <b>{nf.format(w.readCount)}</b> lectures  <b>{nf.format(w.likeCount)}</b> mentions j&apos;aime  <b>{nf.format(w.favoriteCount)}</b> favoris
                    {'  '}<b>{nf.format(w.reviewCount)}</b> avis  <b>{nf.format(w.comments)}</b> commentaires
                    {w.interactionRate !== null && (
                      <>
                        {'  '}<b>{nf1.format(w.interactionRate)} %</b> d&apos;interaction
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ol>
          </Section>
        )}
      </div>
    </>
  );
}

export default function StatsAdmin() {
  const q = useTrendsQuery();
  // Fix 2: the admin scope (every public work, 18+ and withdrawn ones included), so every « lectures » here is one figure.
  const t = useTrends(q, getAdminTrends);
  const bad = typeof q.period === 'string';
  const stats = useFetchState(() => (bad ? Promise.reject({ statusCode: 400 }) : getAdminStats(q.params)), [bad ? q.period : JSON.stringify(q.params)]);
  // The last figures stay on screen while the next period loads.
  const last = useRef<AdminStats | null>(null);
  if (stats.data) last.current = stats.data;
  const s = stats.state === 'error' ? null : (stats.data ?? last.current);
  const filtered = q.genre.length > 0 || !!q.format;

  return (
    <section aria-labelledby="admin-stats-title">
      <h2 id="admin-stats-title" className="ep-page-title" style={{ fontSize: 28, marginBottom: 14 }}>
        Statistiques
      </h2>
      <div className="tr-body">
        <TrendsToolbar q={q} />
        {bad ? (
          <TrendsStatus feed={t.feed} hasData={false} onReset={q.reset} />
        ) : (
          <>
            <h3 className="ep-page-title" style={part}>Plateforme</h3>
            {stats.state === 'error' ? (
              <div className="ep-card" role="alert" style={{ padding: 17 }}>
                <p style={{ color: 'var(--red-text)', fontWeight: 700, margin: '0 0 10px' }}>Impossible de charger les statistiques.</p>
                <button type="button" className="ep-btn-secondary" onClick={stats.retry} style={{ minHeight: 44, padding: '0 16px' }}>
                  Réessayer
                </button>
              </div>
            ) : !s ? (
              <div role="status" aria-busy="true" aria-label="Chargement des statistiques" className="ep-skeleton-delayed tr-kpis">
                {[1, 2, 3, 4, 5].map((i) => (
                  <div key={i} aria-hidden="true" className="ep-card" style={{ height: 88, background: 'var(--surface2)', opacity: 0.5 + i * 0.08 }} />
                ))}
              </div>
            ) : (
              <Platform s={s} filtered={filtered} />
            )}

            <h3 className="ep-page-title" style={part}>Tendances</h3>
            <TrendsStatus feed={t.feed} hasData={!!t.data} onReset={q.reset} />
            {t.data && <TrendsSections headingLevel={4} data={t.data} shown={t.shown} onMore={t.more} filtered={filtered} exportHref={(list) => trendsExportUrl(list, q.params)} />}
          </>
        )}
      </div>
    </section>
  );
}
