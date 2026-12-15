'use client';

// MR-5 « Revenus »: the frame every tab shares (app/revenus/layout.tsx). The redesign draws no Revenus
// screen: this is the prototype's « Revenus » header in the redesign tokens: the eyebrow and title, the two
// actions (« ↗ Ma page publique », the red « Gérer un projet → »), the summary line (counts told apart by
// hierarchy, never « · »), then the tab row. It loads the overview once for the whole section; the
// « Aperçu » tab reads it from here (useRevenueOverview).
// Recorded deviations: « abonné·es » becomes the
// neutral « abonnements »; the eyebrow « Espace créateur·rice » the neutral « Espace création ».
import { createContext, useContext, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { RevenueOverview } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { useSession } from '../../lib/session';
import { useFetchState, type FetchResult } from '../../lib/useFetchState';
import { formatEuros } from '../../lib/work';
import Parts from '../Parts';
import './revenus.css';

export const euros = (cents: number) => `${formatEuros(cents)} €`;
export const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

const TABS = [
  { href: '/revenus', label: 'Aperçu' },
  { href: '/revenus/ma-page', label: 'Ma page de soutien' },
  { href: '/revenus/dons', label: 'Dons' },
  { href: '/revenus/versements', label: 'Versements' },
];

const OverviewContext = createContext<FetchResult<RevenueOverview> | null>(null);

/** The overview the shell loaded (null outside the shell). */
export const useRevenueOverview = () => useContext(OverviewContext);

export default function RevenusShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { account, loading } = useSession();

  if (loading) return <div aria-busy="true" style={{ minHeight: 300 }} />;

  if (!account) {
    return (
      <main style={{ maxWidth: 640, margin: '60px auto', padding: '0 20px', textAlign: 'center' }}>
        <h1 className="ep-page-title" style={{ marginBottom: 10 }}>
          Revenus
        </h1>
        <p style={{ color: 'var(--muted)', fontSize: 15, marginBottom: 20 }}>Connectez-vous pour consulter vos revenus.</p>
        <Link href={`/connexion?redirect=${pathname}`} className="ep-btn-primary" style={{ display: 'inline-block', fontSize: 13, padding: '10px 20px', textDecoration: 'none' }}>
          Se connecter
        </Link>
      </main>
    );
  }

  return <SignedIn slug={account.slug} pathname={pathname} accountId={account.id}>{children}</SignedIn>;
}

function SignedIn({ slug, pathname, accountId, children }: { slug: string; pathname: string; accountId: string; children: ReactNode }) {
  const overview = useFetchState(() => api.getRevenueOverview(), [accountId]);
  const o = overview.data;
  const payout = o && new Date(o.nextPayoutDate).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' });

  return (
    <OverviewContext.Provider value={overview}>
      <main className="ep-rev">
        <header style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div className="ep-eyebrow" style={{ color: 'var(--red-text)' }}>
                Espace création
              </div>
              <h1 className="ep-page-title">Revenus</h1>
            </div>
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <Link href={`/soutenir/profil/${slug}`} className="ep-btn-secondary ep-rev-action">
                <span aria-hidden="true">↗</span> Ma page publique
              </Link>
              <Link href="/projets" className="ep-btn-primary ep-rev-action">
                Gérer un projet <span aria-hidden="true">→</span>
              </Link>
            </div>
          </div>
          {o ? (
            <p data-testid="ep-rev-summary" style={{ margin: 0, fontSize: 14, color: 'var(--muted)' }}>
              <Parts
                peers
                items={[
                  <>
                    <b>{o.projectCount}</b> {plural(o.projectCount, 'projet', 'projets')}
                  </>,
                  <>
                    <b>{o.subscribers.count}</b> {plural(o.subscribers.count, 'abonnement', 'abonnements')}
                  </>,
                  <>
                    ma part <b>{euros(o.myMonthlyCents)}/mois</b>
                  </>,
                  <>
                    prochain versement le <b>{payout}</b>
                  </>,
                ]}
              />
            </p>
          ) : (
            <div aria-hidden="true" className="ep-skeleton-delayed" style={{ height: 18, maxWidth: 420, borderRadius: 4, background: 'var(--chip)', opacity: 0.5 }} />
          )}
        </header>

        <nav aria-label="Revenus" className="ep-rev-tabs">
          {TABS.map((t) => (
            <Link key={t.href} href={t.href} aria-current={pathname === t.href ? 'page' : undefined} className="ep-rev-tab">
              {t.label}
            </Link>
          ))}
        </nav>

        {children}
      </main>
    </OverviewContext.Provider>
  );
}
