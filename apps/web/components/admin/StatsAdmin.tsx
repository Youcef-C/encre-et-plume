'use client';

// AD-7: « Statistiques » section of the admin console. Read-only metric cards (label + value pairs, never
// colour-only), the registered-to-publishing funnel as three figures, the last 30 days of the F-23 rollup, and the
// 2026-08-05 addendum: top genres, publications per day and per type, the interaction rate of the most read works.
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { AdminStats } from '@encre-et-plume/shared';
import { getAdminStats } from '../../lib/api';
import { useFetchState } from '../../lib/useFetchState';

const nf = new Intl.NumberFormat('fr-FR');
const nf1 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
const pct = (n: number, of: number) => `${of ? Math.round((n / of) * 100) : 0} % des comptes`;
const sum = (s: AdminStats, k: 'visits' | 'uniques' | 'reads' | 'signups') => s.series.reduce((n, d) => n + d[k], 0);

function Card({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="ep-card" style={{ padding: '14px 16px', minWidth: 0 }}>
      <dt style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.12em', color: 'var(--muted2)' }}>{label}</dt>
      <dd style={{ margin: '6px 0 0' }}>
        <span style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(28px, 4vw, 40px)', lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>{value}</span>
        {hint && <span style={{ display: 'block', marginTop: 4, fontSize: 12, color: 'var(--muted)' }}>{hint}</span>}
      </dd>
    </div>
  );
}

const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, margin: '0 0 28px' } as const;
const h3 = { fontSize: 18, margin: '0 0 12px' } as const;
const th = { padding: '10px 14px', textAlign: 'right', fontWeight: 700, fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.14em', color: 'var(--muted2)', whiteSpace: 'nowrap' } as const;
const td = { padding: '10px 14px', textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } as const;

export default function StatsAdmin() {
  const { state, data: s, retry } = useFetchState(() => getAdminStats(), []);

  return (
    <section aria-labelledby="admin-stats-title">
      <h2 id="admin-stats-title" className="ep-page-title" style={{ fontSize: 28, marginBottom: 14 }}>
        Statistiques
      </h2>

      {state === 'error' ? (
        <div className="ep-card" style={{ padding: 17 }}>
          <p style={{ color: 'var(--red-text)', fontWeight: 700, margin: '0 0 10px' }}>Impossible de charger les statistiques.</p>
          <button type="button" className="ep-btn-secondary" onClick={retry} style={{ minHeight: 44, padding: '0 16px' }}>
            Réessayer
          </button>
        </div>
      ) : state === 'loading' || !s ? (
        <div role="status" aria-busy="true" aria-label="Chargement des statistiques" className="ep-skeleton-delayed" style={grid}>
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} aria-hidden="true" className="ep-card" style={{ height: 88, background: 'var(--surface2)', opacity: 0.5 + i * 0.08 }} />
          ))}
        </div>
      ) : (
        <>
          <dl aria-label="Chiffres clés" style={grid}>
            <Card label="Comptes" value={nf.format(s.users)} />
            <Card label="Œuvres publiées" value={nf.format(s.works)} />
            <Card label="Lectures" value={nf.format(s.reads)} />
            <Card label="Concours actifs" value={nf.format(s.contestsActive)} />
            <Card label="Signalements ouverts" value={nf.format(s.reports.open)} hint={`${nf.format(s.reports.resolved)} résolus`} />
          </dl>

          <h3 className="ep-page-title" style={h3}>Part des comptes qui publient</h3>
          <dl aria-label="Entonnoir des comptes" style={grid}>
            <Card label="Contributions" value={nf.format(s.funnel.contributors)} hint={`${pct(s.funnel.contributors, s.funnel.registered)}, au moins un commentaire ou un avis`} />
            <Card label="Création" value={nf.format(s.funnel.creators)} hint={`${pct(s.funnel.creators, s.funnel.registered)}, crédit sur une œuvre publiée (chapitres inclus) ou illustration publiée`} />
            <Card label="Publication" value={nf.format(s.funnel.publishedAuthors)} hint={`${pct(s.funnel.publishedAuthors, s.funnel.registered)}, avec un crédit sur une œuvre publiée`} />
          </dl>

          <h3 className="ep-page-title" style={h3}>Audience sur 30 jours</h3>
          <dl aria-label="Audience sur 30 jours" style={grid}>
            <Card label="Visites" value={nf.format(sum(s, 'visits'))} />
            <Card label="Visites uniques (somme des jours)" value={nf.format(sum(s, 'uniques'))} />
            <Card label="Lectures" value={nf.format(sum(s, 'reads'))} />
            <Card label="Inscriptions" value={nf.format(sum(s, 'signups'))} hint={s.signupConversion === null ? 'Aucune visite' : `${String(s.signupConversion).replace('.', ',')} % des visites uniques`} />
          </dl>

          <div className="ep-card" style={{ overflowX: 'auto', marginBottom: 28 }}>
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
                    <th scope="row" style={{ ...td, textAlign: 'left', fontWeight: 500 }}>
                      {new Date(`${d.day}T00:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' })}
                    </th>
                    <td style={td}>{nf.format(d.visits)}</td>
                    <td style={td}>{nf.format(d.uniques)}</td>
                    <td style={td}>{nf.format(d.reads)}</td>
                    <td style={td}>{nf.format(d.signups)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3 className="ep-page-title" style={h3}>Publications sur 30 jours</h3>
          <dl aria-label="Publications sur 30 jours" style={grid}>
            <Card label="Œuvres" value={nf.format(s.publications.reduce((n, d) => n + d.works, 0))} hint="nouvelles œuvres publiées" />
            <Card label="Chapitres" value={nf.format(s.publications.reduce((n, d) => n + d.chapters, 0))} hint="mis en ligne" />
            <Card label="Illustrations" value={nf.format(s.publications.reduce((n, d) => n + d.illustrations, 0))} hint="publiées" />
          </dl>
          {(() => {
            const active = s.publications.filter((d) => d.works + d.chapters + d.illustrations > 0).reverse();
            return active.length === 0 ? (
              <p style={{ margin: '-14px 0 28px', fontSize: 13, color: 'var(--muted)' }}>Aucune publication sur 30 jours.</p>
            ) : (
              <div className="ep-card" style={{ overflowX: 'auto', marginBottom: 28 }}>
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
                        <th scope="row" style={{ ...td, textAlign: 'left', fontWeight: 500 }}>
                          {new Date(`${d.day}T00:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' })}
                        </th>
                        <td style={td}>{nf.format(d.works)}</td>
                        <td style={td}>{nf.format(d.chapters)}</td>
                        <td style={td}>{nf.format(d.illustrations)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })()}

          {s.topGenres.length > 0 && (
            <>
              <h3 className="ep-page-title" style={h3}>Genres les plus lus sur 30 jours</h3>
              <div className="ep-card" style={{ overflowX: 'auto', marginBottom: 28 }}>
                <table aria-label="Genres les plus lus sur 30 jours" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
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
            </>
          )}

          {s.topWorks.length > 0 && (
            <>
              <h3 className="ep-page-title" style={h3}>Œuvres les plus lues</h3>
              <ol className="ep-card" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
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
            </>
          )}
        </>
      )}
    </section>
  );
}
