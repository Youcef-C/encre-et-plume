'use client';

// MR-5 « Revenus » › « Aperçu » (route /revenus). The redesign draws no Revenus screen: this is the
// prototype's APERÇU section in the redesign tokens (flat --surface cards, 1px --line, 4px radius, the 2px
// ink rule under the heads): four stat cards (the dark « Ma part mensuelle » first), « Mes projets :
// revenus & parts » (a real table, stacked into labelled cards on a phone), the 8-month « Ma part
// mensuelle » bars with their yearly change, « Par palier » and « Activité récente ». Every « ma part » is
// computed server-side from the split version recorded on each earning, never the live split.
// Recorded deviations: no emoji role marks (the craft label alone); « Abonnés » / « abonné·es » become
// « Abonnements »; « churn » becomes « désabonnements »; « Par palier » adds what each tier earned (the
// story's « revenue per tier »); each activity entry names its project and shows the amount.
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import type { RevenueActivityItem, RevenueActivityResponse, RevenueProjectRow, RevenueProjectsResponse, RevenueTrend } from '@encre-et-plume/shared';
import { REVENUE_TREND_MONTHS, REVENUE_WINDOW_DAYS } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { useFetchState, useOverride, type FetchResult } from '../../lib/useFetchState';
import { relativeTime } from '../../lib/notifications';
import { creditLabel } from '../../lib/credits';
import Parts from '../Parts';
import { euros, plural, useRevenueOverview } from './RevenusShell';

const pct = (x: number) => `${x.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`;
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** « 2026-12 » → « Déc » (bars) and « Déc 2026 » (the table alternative). */
const monthLabel = (ym: string, withYear = false) => {
  const [y, m] = ym.split('-').map(Number);
  const short = capitalize(new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('fr-FR', { month: 'short', timeZone: 'UTC' }).replace('.', ''));
  return withYear ? `${short} ${y}` : short;
};

const h2: React.CSSProperties = { fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 19, textTransform: 'uppercase', margin: 0 };
const muted: React.CSSProperties = { fontSize: 12, color: 'var(--muted2)', fontWeight: 500 };

export default function ApercuClient() {
  return (
    <>
      <StatCards />
      <ProjectsCard />
      <div className="ep-rev-split">
        <TrendCard />
        <ByTierCard />
      </div>
      <ActivityCard />
    </>
  );
}

/** A section's own load states: skeleton (labelled), terminal error with « Réessayer ». */
function Loadable<T>({ f, loading, error, height = 120, children }: { f: FetchResult<T> | null; loading: string; error: string; height?: number; children: (data: T) => ReactNode }) {
  if (f?.state === 'error') {
    return (
      <div role="alert" style={{ padding: '24px 16px', textAlign: 'center' }}>
        <p style={{ color: 'var(--red-text)', fontSize: 13, fontWeight: 700, margin: '0 0 12px' }}>{error}</p>
        <button type="button" onClick={f.retry} className="ep-btn-primary" style={{ minHeight: 44 }}>
          Réessayer
        </button>
      </div>
    );
  }
  if (!f?.data) {
    return (
      <div role="status" aria-label={loading} style={{ padding: 18 }}>
        <div aria-hidden="true" className="ep-skeleton-delayed" style={{ height, borderRadius: 4, background: 'var(--chip)', opacity: 0.5 }} />
      </div>
    );
  }
  return <>{children(f.data)}</>;
}

function StatCards() {
  const overview = useRevenueOverview();
  return (
    <Loadable f={overview} loading="Chargement des chiffres…" error="Impossible de charger les chiffres." height={88}>
      {(o) => {
        const projets = o.projectCount ? `sur ${o.projectCount} ${plural(o.projectCount, 'projet', 'projets')}` : 'sur ma page de soutien';
        const d = o.subscribers.delta;
        const cards: { key: string; label: string; value: string; sub: ReactNode; dark?: boolean }[] = [
          { key: 'mine', label: 'Ma part mensuelle', value: euros(o.myMonthlyCents), sub: o.projectCount ? `réparti ${projets}` : projets, dark: true },
          { key: 'month', label: 'Ce mois-ci', value: euros(o.thisMonth.totalCents), sub: <Parts items={[`${euros(o.thisMonth.subscriptionsCents)} abonnements`, `${euros(o.thisMonth.donationsCents)} dons`]} /> },
          {
            key: 'subs',
            label: 'Abonnements',
            value: String(o.subscribers.count),
            sub: (
              <Parts
                items={[
                  <>
                    <span aria-hidden="true" style={{ color: d > 0 ? 'var(--red-text)' : undefined, fontWeight: 700 }}>
                      {d > 0 ? `+${d}` : d < 0 ? `−${-d}` : 'stable'}
                    </span>
                    <span className="ep-rev-sr">
                      {d > 0 ? `en hausse de ${d}` : d < 0 ? `en baisse de ${-d}` : 'stable'} sur {REVENUE_WINDOW_DAYS} jours
                    </span>
                  </>,
                  projets,
                ]}
              />
            ),
          },
          { key: 'gross', label: 'Brut des projets', value: euros(o.grossCents), sub: 'avant partage entre membres' },
        ];
        return (
          <ul aria-label="Chiffres clés" className="ep-rev-stats ep-rev-stats--4">
            {cards.map((c) => (
              <li key={c.key} aria-labelledby={`ep-rev-stat-${c.key}`} className={`ep-rev-stat${c.dark ? ' ep-rev-stat--dark' : ''}`}>
                <div id={`ep-rev-stat-${c.key}`} className="ep-rev-stat-label">
                  {c.label}
                </div>
                <div className="ep-rev-stat-value">{c.value}</div>
                <div className="ep-rev-stat-sub">{c.sub}</div>
              </li>
            ))}
          </ul>
        );
      }}
    </Loadable>
  );
}

const NA = <span className="ep-rev-sr">sans objet</span>;

function ProjectsCard() {
  const f = useFetchState(() => api.getRevenueProjects(), []);
  const [data, setData] = useOverride<RevenueProjectsResponse | null>(f.data);
  const more = usePager(data?.nextCursor ?? null, (cursor) => api.getRevenueProjects(cursor), (page) =>
    setData((prev) => prev && { ...prev, items: [...prev.items, ...page.items], nextCursor: page.nextCursor }),
  );

  return (
    <section aria-labelledby="ep-rev-projects" className="ep-rev-card">
      <div className="ep-rev-card-head" style={{ alignItems: 'baseline' }}>
        <h2 id="ep-rev-projects" style={h2}>
          <Parts items={['Mes projets', 'revenus & parts']} />
        </h2>
        <span style={muted}>le soutien va au projet, puis se répartit entre les membres</span>
      </div>
      <Loadable f={data ? { ...f, data } : f} loading="Chargement des projets…" error="Impossible de charger les projets.">
        {(d) =>
          d.items.length === 0 ? (
            <p className="ep-rev-empty">Aucun projet pour l&apos;instant</p>
          ) : (
            <>
              {/* Explicit roles: the phone layout's display:block drops a table's implicit ones in some browsers. */}
              <table role="table" aria-labelledby="ep-rev-projects" className="ep-rev-table">
                <thead role="rowgroup">
                  <tr role="row">
                    {['Projet', 'Rôle', 'Abonnements', 'Brut /mois', 'Ma part', '= /mois'].map((h) => (
                      <th key={h} scope="col" role="columnheader">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {d.items.map((r) => (
                    <ProjectRow key={`${r.scope}:${r.scopeId}`} row={r} />
                  ))}
                </tbody>
                <tfoot role="rowgroup">
                  <tr role="row">
                    <td role="cell" data-label="">Total</td>
                    <td role="cell" data-label="" />
                    <td role="cell" data-label="Abonnements">{d.totals.subscriberCount}</td>
                    <td role="cell" data-label="Brut /mois">{euros(d.totals.grossMonthlyCents)}</td>
                    <td role="cell" data-label="" />
                    <td role="cell" data-label="= /mois">{euros(d.totals.myMonthlyCents)}</td>
                  </tr>
                </tfoot>
              </table>
              {more.node}
            </>
          )
        }
      </Loadable>
    </section>
  );
}

function ProjectRow({ row: r }: { row: RevenueProjectRow }) {
  const name =
    r.scope === 'profile' ? (
      <Link href="/revenus/ma-page">Ma page de soutien</Link>
    ) : r.slug && r.state !== 'deleted' ? (
      <Link href={`/soutenir/oeuvre/${r.slug}`}>{r.title}</Link>
    ) : (
      r.title
    );
  const role = r.role ? capitalize(creditLabel(r.role)) : 'Profil';
  const ended = r.state === 'left' ? 'ancien membre' : r.state === 'deleted' ? 'projet supprimé' : null;
  return (
    <tr role="row" className="ep-row-hover">
      <td role="cell" data-label="Projet" className="ep-rev-td-name">
        {name}
      </td>
      <td role="cell" data-label="Rôle">{ended ? <Parts items={[role, ended]} /> : role}</td>
      <td role="cell" data-label="Abonnements">{r.subscriberCount ?? NA}</td>
      <td role="cell" data-label="Brut /mois">{r.grossMonthlyCents === null ? NA : euros(r.grossMonthlyCents)}</td>
      <td role="cell" data-label="Ma part" className="ep-rev-td-share">
        {ended ? NA : r.mySharePct === null ? 'à définir' : pct(r.mySharePct)}
      </td>
      <td role="cell" data-label="= /mois" className="ep-rev-td-mine">
        {euros(r.myMonthlyCents)}
      </td>
    </tr>
  );
}

function TrendCard() {
  const f = useFetchState(() => api.getRevenueTrend(REVENUE_TREND_MONTHS), []);
  return (
    <figure aria-labelledby="ep-rev-trend" className="ep-rev-card ep-rev-pad" style={{ margin: 0 }}>
      <Loadable f={f} loading="Chargement de la courbe…" error="Impossible de charger la courbe." height={170}>
        {(t) => <Trend t={t} />}
      </Loadable>
    </figure>
  );
}

function Trend({ t }: { t: RevenueTrend }) {
  const max = Math.max(...t.months.map((m) => m.myCents), 1);
  const yoy = t.yearOverYearPct;
  const n = t.months.length;
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 18 }}>
        <h2 id="ep-rev-trend" style={h2}>
          Ma part mensuelle
        </h2>
        <span style={muted}>{n} derniers mois</span>
        {yoy !== null && (
          // The rise in the accent the design draws; a fall in the neutral ink (never red, a state colour).
          <span style={{ marginLeft: 'auto', fontSize: 12, fontWeight: 700, color: yoy >= 0 ? 'var(--red-text)' : 'var(--muted)' }}>
            <span aria-hidden="true">{`${yoy >= 0 ? '+' : '−'}${pct(Math.abs(yoy))} sur l'année`}</span>
            <span className="ep-rev-sr">{`${yoy >= 0 ? 'en hausse' : 'en baisse'} de ${pct(Math.abs(yoy))} sur un an`}</span>
          </span>
        )}
      </div>
      {t.months.every((m) => m.myCents === 0) && <p className="ep-rev-empty" style={{ padding: '0 0 12px' }}>Aucun revenu sur la période pour l&apos;instant</p>}
      <div aria-hidden="true" className="ep-rev-bars">
        {t.months.map((m, i) => (
          <div key={m.month} className="ep-rev-bar-col">
            <div
              className={`ep-rev-bar${i === n - 1 ? ' ep-rev-bar--now' : i >= n - 4 ? ' ep-rev-bar--ink' : ''}`}
              style={{ height: `${Math.max(4, Math.round((m.myCents / max) * 150))}px` }}
            />
            <span style={{ fontSize: 11, fontWeight: 700, color: i === n - 1 ? 'var(--ink)' : 'var(--muted)' }}>{monthLabel(m.month)}</span>
          </div>
        ))}
      </div>
      <table className="ep-rev-sr">
        <caption>Ma part mensuelle par mois</caption>
        <tbody>
          {t.months.map((m) => (
            <tr key={m.month}>
              <th scope="row">{monthLabel(m.month, true)}</th>
              <td>{euros(m.myCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function ByTierCard() {
  const f = useFetchState(() => api.getRevenueByTier(), []);
  return (
    <section aria-labelledby="ep-rev-tiers" className="ep-rev-card ep-rev-pad">
      <h2 id="ep-rev-tiers" style={{ ...h2, fontSize: 18, marginBottom: 4 }}>
        Par palier
      </h2>
      <Loadable f={f} loading="Chargement des paliers…" error="Impossible de charger les paliers.">
        {(b) => {
          const top = Math.max(...b.tiers.map((t) => t.subscriberCount), 1);
          return (
            <>
              <div style={{ ...muted, marginBottom: 14 }}>
                <Parts
                  items={[
                    b.title ?? 'Ma page de soutien',
                    <>
                      <b>{b.total}</b> {plural(b.total, 'abonnement', 'abonnements')}
                    </>,
                  ]}
                />
              </div>
              {b.tiers.length === 0 ? (
                <p className="ep-rev-empty" style={{ padding: '8px 0' }}>
                  Aucun palier pour l&apos;instant
                </p>
              ) : (
                <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
                  {b.tiers.map((t) => (
                    <li key={t.id}>
                      <div style={{ display: 'flex', gap: 8, fontSize: 13, marginBottom: 5 }}>
                        <Parts lead items={[t.name, euros(t.priceCents), `${euros(t.revenueCents)} sur ${REVENUE_WINDOW_DAYS} jours`]} style={{ minWidth: 0 }} />
                        <b style={{ marginLeft: 'auto' }}>{t.subscriberCount}</b>
                      </div>
                      <div aria-hidden="true" className="ep-rev-meter">
                        <div style={{ width: `${Math.round((t.subscriberCount / top) * 100)}%` }} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {b.retentionRate !== null && b.churnRate !== null && (
                <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--line)', fontSize: 13, color: 'var(--muted)' }}>
                  <Parts
                    peers
                    items={[
                      <>
                        Taux de rétention <b>{pct(b.retentionRate)}</b>
                      </>,
                      <>
                        désabonnements <b>{pct(b.churnRate)}</b>
                      </>,
                    ]}
                  />
                </div>
              )}
            </>
          );
        }}
      </Loadable>
    </section>
  );
}

const DISC: Record<RevenueActivityItem['type'], { glyph: string; tone: string }> = {
  new_sub: { glyph: '＋', tone: 'ep-rev-disc--red' },
  donation: { glyph: '€', tone: 'ep-rev-disc--ink' },
  tier_upgrade: { glyph: '↑', tone: 'ep-rev-disc--red' },
  cancellation: { glyph: '−', tone: '' },
  refund: { glyph: '←', tone: '' }, // MR-7: money given back
};

function ActivityCard() {
  const f = useFetchState(() => api.getRevenueActivity(), []);
  const [data, setData] = useOverride<RevenueActivityResponse | null>(f.data);
  const more = usePager(data?.nextCursor ?? null, (cursor) => api.getRevenueActivity(cursor), (page) =>
    setData((prev) => prev && { ...prev, items: [...prev.items, ...page.items], nextCursor: page.nextCursor }),
  );
  return (
    <section aria-labelledby="ep-rev-activity" className="ep-rev-card ep-rev-pad">
      <h2 id="ep-rev-activity" style={{ ...h2, marginBottom: 8 }}>
        Activité récente
      </h2>
      <Loadable f={data ? { ...f, data } : f} loading="Chargement de l'activité…" error="Impossible de charger l'activité.">
        {(d) =>
          d.items.length === 0 ? (
            <p className="ep-rev-empty">Aucune activité pour l&apos;instant</p>
          ) : (
            <>
              <ul aria-labelledby="ep-rev-activity" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {d.items.map((a) => (
                  <ActivityRow key={`${a.type}:${a.id}`} a={a} />
                ))}
              </ul>
              {more.node}
            </>
          )
        }
      </Loadable>
    </section>
  );
}

function ActivityRow({ a }: { a: RevenueActivityItem }) {
  const who = <b style={{ color: 'var(--ink)' }}>{a.actor?.displayName ?? 'Une personne'}</b>;
  const what =
    a.type === 'new_sub' ? (
      <>
        {who} rejoint le palier <b>{a.tierName}</b>
      </>
    ) : a.type === 'tier_upgrade' ? (
      <>
        {who} passe au palier <b>{a.tierName}</b>
      </>
    ) : a.type === 'donation' ? (
      <>
        {who} a laissé un don de <b>{euros(a.amountCents)}</b>
      </>
    ) : a.type === 'refund' ? (
      <span style={{ color: 'var(--muted)' }}>
        Remboursement de <b>{euros(a.amountCents)}</b> à {who}
      </span>
    ) : (
      <span style={{ color: 'var(--muted)' }}>
        {who} a résilié son abonnement {a.tierName}
      </span>
    );
  return (
    <li className="ep-rev-activity">
      <span aria-hidden="true" className={`ep-rev-disc ${DISC[a.type].tone}`}>
        {DISC[a.type].glyph}
      </span>
      <div style={{ flex: 1, minWidth: 0, fontSize: 14, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span style={{ overflowWrap: 'anywhere' }}>{what}</span>
        <span style={{ fontSize: 12, color: 'var(--muted2)' }}>{a.scopeTitle ?? 'Ma page de soutien'}</span>
      </div>
      <Parts items={[euros(a.amountCents), relativeTime(a.createdAt)]} style={{ fontSize: 12, whiteSpace: 'nowrap' }} />
    </li>
  );
}

/** « Voir plus »: the next page by cursor, its own pending and error states. */
function usePager<T>(cursor: string | null, load: (cursor: string) => Promise<T>, append: (page: T) => void) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  async function next() {
    if (!cursor) return;
    setPending(true);
    setFailed(false);
    try {
      append(await load(cursor));
    } catch {
      setFailed(true);
    }
    setPending(false);
  }
  return {
    node: cursor && (
      <div style={{ padding: '12px 0 0', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <button type="button" onClick={() => void next()} disabled={pending} className="ep-btn-secondary" style={{ minHeight: 44, fontSize: 12, padding: '9px 16px' }}>
          Voir plus
        </button>
        {failed && (
          <span role="alert" style={{ color: 'var(--red-text)', fontSize: 12, fontWeight: 700 }}>
            Impossible de charger la suite.
          </span>
        )}
      </div>
    ),
  };
}
