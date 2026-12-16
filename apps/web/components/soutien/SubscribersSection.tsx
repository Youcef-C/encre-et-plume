'use client';

// MR-4 « Abonnés du projet », the owner's roster, under the tiers on the support page (the prototype draws
// it right below the tier editor of the project's « Soutien » tab; the redesign does not draw it). Replica
// of that section in the redesign tokens: the heading and its count line, the segment chips « Tous »,
// « Nouveaux », « Mécènes », « À risque » with their counts (a toggle group, auto-applied), « Trié par :
// contribution », then the table: avatar, name and handle (or the « Nouvel abonnement » / « À risque »
// line: the flag only, never its reason), the tier badge (filled for the Mécène tier and above), « Depuis »,
// « € / mois », « Message ». The headline counts both predicates: who renews, whose access still runs.
// Recorded deviations: inclusive copy (« Abonnés du projet » becomes « Abonnements du projet », the
// « Abonné·e » column « Personne », « N abonné·es » « N personnes abonnées », plus « M avec un accès en
// cours »); « contribution » has no ▾
// (it is the only sort); « Voir les N abonné·es → » is the page's « Voir plus »; the « Par palier » card
// with « rétention / churn » (drawn on the prototype's « Revenus › Aperçu », MR-5's) sits under the table
// because the story asks for it here.
import { useRef, useState } from 'react';
import Link from 'next/link';
import type { SubscriberFilter, SubscriberRow, SubscribersResponse, SupportScope } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { useFetchState, useOverride } from '../../lib/useFetchState';
import { useMessaging } from '../../lib/messaging';
import { formatEuros } from '../../lib/work';
import { errText } from '../appels/modalShell';
import { dotAvatar } from '../oeuvre/Sidebar';
import Parts from '../Parts';
import './subscribers.css';

const FILTERS: { key: SubscriberFilter; label: string }[] = [
  { key: 'all', label: 'Tous' },
  { key: 'new', label: 'Nouveaux' },
  { key: 'patrons', label: 'Mécènes' },
  { key: 'at_risk', label: 'À risque' },
];

const euros = (cents: number) => `${formatEuros(cents)} €`;
const pct = (n: number) => `${n.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`;
const people = (n: number) => `personne${n > 1 ? 's' : ''} abonnée${n > 1 ? 's' : ''}`;

/** How long ago, the prototype's « 2 h », « 12 j », « 14 mois ». */
export function durationSince(iso: string, now = Date.now()): string {
  const hours = Math.max(0, now - new Date(iso).getTime()) / 3_600_000;
  if (hours < 24) return `${Math.max(1, Math.floor(hours))} h`;
  const days = Math.floor(hours / 24);
  return days < 30 ? `${days} j` : `${Math.floor(days / 30)} mois`;
}

const sectionTitle: React.CSSProperties = { fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 22, textTransform: 'uppercase', margin: 0 };

export default function SubscribersSection({ scope, scopeId, title }: { scope: SupportScope; scopeId: string; title: string }) {
  const [filter, setFilter] = useState<SubscriberFilter>('all');
  const feed = useFetchState(() => api.getSubscribers(scope, scopeId, filter), [scope, scopeId, filter]);
  const [data, setData] = useOverride<SubscribersResponse | null>(feed.data);
  const metrics = useFetchState(() => api.getSubscriberMetrics(scope, scopeId), [scope, scopeId]);
  // The chips keep their counts while another segment loads.
  const last = useRef<Pick<SubscribersResponse, 'counts' | 'totals'> | null>(null);
  if (data) last.current = { counts: data.counts, totals: data.totals };
  const counts = data?.counts ?? last.current?.counts ?? null;
  const totals = data?.totals ?? last.current?.totals ?? null;
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);

  const heading = scope === 'project' ? 'Abonnements du projet' : 'Abonnements à votre profil';

  async function loadMore() {
    if (!data?.nextCursor) return;
    setLoadingMore(true);
    setMoreError(false);
    try {
      const next = await api.getSubscribers(scope, scopeId, filter, data.nextCursor);
      setData((prev) => prev && { ...prev, items: [...prev.items, ...next.items], nextCursor: next.nextCursor });
    } catch {
      setMoreError(true);
    }
    setLoadingMore(false);
  }

  return (
    <section aria-labelledby="ep-roster-title" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', borderBottom: '2px solid var(--ink)', paddingBottom: 9 }}>
        <h2 id="ep-roster-title" style={sectionTitle}>
          {heading}
        </h2>
        {totals && (
          // Both predicates, labelled: the subscriptions that renew, and those whose access still runs.
          <Parts
            peers
            items={[
              <>
                <b>{totals.recurring}</b> {people(totals.recurring)}
                {scope === 'project' ? ` à ${title}` : ''}
              </>,
              <>
                <b>{totals.withAccess}</b> avec un accès en cours
              </>,
            ]}
            style={{ fontSize: 13 }}
          />
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div role="group" aria-label="Segments" style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
          {FILTERS.map(({ key, label }) => {
            const on = key === filter;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={on}
                onClick={() => setFilter(key)}
                className={`ep-chip-toggle ${on ? 'ep-btn-dark' : 'ep-btn-secondary'}`}
                style={{ padding: '6px 12px', fontSize: 13 }}
              >
                <Parts items={[label, counts ? String(counts[key]) : null]} />
              </button>
            );
          })}
        </div>
        <span style={{ marginLeft: 'auto', fontSize: 13, color: 'var(--muted2)' }}>
          Trié par : <b style={{ color: 'var(--ink)' }}>contribution</b>
        </span>
      </div>

      {feed.state === 'error' ? (
        <div role="alert" className="ep-roster" style={{ padding: '28px 16px', textAlign: 'center' }}>
          <p style={{ color: 'var(--red-text)', fontSize: 13, fontWeight: 700, margin: '0 0 12px' }}>Impossible de charger les abonnements.</p>
          <button type="button" onClick={feed.retry} className="ep-btn-primary">
            Réessayer
          </button>
        </div>
      ) : !data ? (
        <div role="status" aria-label="Chargement des abonnements…" className="ep-roster">
          {[0, 1, 2].map((i) => (
            <div key={i} aria-hidden="true" className="ep-skeleton-delayed" style={{ height: 62, borderBottom: '1px solid var(--line)', background: 'var(--chip)', opacity: 0.5 }} />
          ))}
        </div>
      ) : data.items.length === 0 ? (
        <div className="ep-roster" style={{ padding: '30px 16px', textAlign: 'center' }}>
          <p style={{ margin: 0, fontSize: 14, color: 'var(--muted)' }}>
            {data.counts.all === 0 ? "Aucun abonnement pour l'instant" : 'Aucun abonnement dans ce segment'}
          </p>
        </div>
      ) : (
        <div className="ep-roster">
          <table aria-labelledby="ep-roster-title">
            <thead>
              <tr>
                <th scope="col">Personne</th>
                <th scope="col">Palier</th>
                <th scope="col">Depuis</th>
                <th scope="col" aria-sort="descending">
                  € / mois
                </th>
                <th scope="col">
                  <span className="sr-only">Message</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((r) => (
                <RosterRow key={r.id} row={r} />
              ))}
            </tbody>
          </table>
          {data.nextCursor && (
            <div style={{ padding: '12px 18px', borderTop: '1px solid var(--line)', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <button type="button" onClick={() => void loadMore()} disabled={loadingMore} className="ep-btn-secondary" style={{ minHeight: 44, fontSize: 12, padding: '9px 16px' }}>
                Voir plus
              </button>
              {moreError && (
                <span role="alert" style={{ ...errText, margin: 0 }}>
                  Impossible de charger la suite.
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {metrics.data && metrics.data.tiers.length > 0 && (
        <section aria-labelledby="ep-roster-dist" className="ep-roster-dist">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <h3 id="ep-roster-dist" style={{ ...sectionTitle, fontSize: 18 }}>
              Par palier
            </h3>
            <Parts items={[title, `${metrics.data.total} abonnement${metrics.data.total > 1 ? 's' : ''}`]} style={{ fontSize: 12 }} />
          </div>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 13 }}>
            {metrics.data.tiers.map((t) => {
              const max = Math.max(...metrics.data!.tiers.map((x) => x.count), 1);
              return (
                <li key={t.id} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <div style={{ display: 'flex', fontSize: 13, fontWeight: 700 }}>
                    <Parts items={[t.name, euros(t.priceCents)]} />
                    <span style={{ marginLeft: 'auto', color: 'var(--muted2)' }}>{t.count}</span>
                  </div>
                  <div aria-hidden="true" style={{ height: 8, background: 'var(--line)', borderRadius: 4, overflow: 'hidden' }}>
                    <div style={{ height: '100%', width: `${(t.count / max) * 100}%`, background: 'var(--red)' }} />
                  </div>
                </li>
              );
            })}
          </ul>
          <div style={{ paddingTop: 13, borderTop: '1px solid var(--line)', fontSize: 13 }}>
            {metrics.data.retentionRate === null || metrics.data.churnRate === null ? (
              <span style={{ color: 'var(--muted)' }}>Rétention mesurable après {metrics.data.periodDays} jours d’abonnements</span>
            ) : (
              <Parts
                items={[
                  <>
                    Taux de rétention <b>{pct(metrics.data.retentionRate)}</b>
                  </>,
                  `churn ${pct(metrics.data.churnRate)}`,
                  `sur ${metrics.data.periodDays} jours`,
                ]}
              />
            )}
          </div>
        </section>
      )}
    </section>
  );
}

function RosterRow({ row: r }: { row: SubscriberRow }) {
  const { openDm } = useMessaging();
  const [error, setError] = useState<string | null>(null);
  const name = r.supporter?.displayName ?? 'Anonyme';

  async function message() {
    if (!r.supporter) return;
    setError(await openDm(r.supporter.id));
  }

  return (
    <tr className={`ep-row-hover${r.atRisk ? ' ep-roster-row--risk' : ''}`}>
      <td>
        <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
          <span aria-hidden="true" style={dotAvatar(38, r.supporter?.avatar ?? null)} />
          <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
            {r.supporter ? (
              <Link href={`/${r.supporter.slug}`} style={{ fontSize: 14, fontWeight: 700, color: 'var(--ink)', overflowWrap: 'anywhere' }}>
                {name}
              </Link>
            ) : (
              <b style={{ fontSize: 14 }}>{name}</b>
            )}
            {r.atRisk ? (
              // The flag only: why (a refused card, a cancel) stays the supporter's (data minimisation).
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--red-text)' }}>À risque</span>
            ) : r.isNew ? (
              <Parts items={['Nouvel abonnement', r.supporter ? `@${r.supporter.slug}` : null]} style={{ fontSize: 12, color: 'var(--red-text)' }} />
            ) : (
              r.supporter && <span style={{ fontSize: 12, color: 'var(--muted2)', overflowWrap: 'anywhere' }}>@{r.supporter.slug}</span>
            )}
            {error && (
              <span role="alert" style={{ ...errText, margin: 0 }}>
                {error}
              </span>
            )}
          </div>
        </div>
      </td>
      <td>
        <span
          style={{
            fontSize: 12,
            fontWeight: 700,
            borderRadius: 4,
            padding: '2px 9px',
            whiteSpace: 'nowrap',
            border: `1px solid ${r.patron ? 'var(--ink)' : 'var(--line)'}`,
            background: r.patron ? 'var(--ink)' : 'transparent',
            color: r.patron ? 'var(--paper)' : 'var(--ink)',
          }}
        >
          {r.tierName}
        </span>
      </td>
      <td style={{ color: 'var(--muted)', whiteSpace: 'nowrap' }}>
        <span className="ep-roster-label">Depuis : </span>
        {durationSince(r.since)}
      </td>
      <td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{euros(r.monthlyCents)}</td>
      <td>
        {r.supporter && (
          <button type="button" onClick={() => void message()} aria-label={`Message à ${name}`} className="ep-btn-compact ep-btn-compact--secondary">
            Message
          </button>
        )}
      </td>
    </tr>
  );
}
