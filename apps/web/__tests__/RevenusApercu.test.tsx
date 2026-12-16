import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  AccountSummary,
  RevenueActivityResponse,
  RevenueByTier,
  RevenueOverview,
  RevenueProjectsResponse,
  RevenueTrend,
} from '@encre-et-plume/shared';

const { session, nav } = vi.hoisted(() => ({
  session: { account: null as AccountSummary | null, loading: false },
  nav: { pathname: '/revenus' },
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));
vi.mock('../lib/session', () => ({ useSession: () => session }));
vi.mock('../lib/api', () => ({
  getRevenueOverview: vi.fn(),
  getRevenueProjects: vi.fn(),
  getRevenueTrend: vi.fn(),
  getRevenueByTier: vi.fn(),
  getRevenueActivity: vi.fn(),
}));

import * as api from '../lib/api';
import RevenusShell from '../components/revenus/RevenusShell';
import ApercuClient from '../components/revenus/ApercuClient';

const HOUR = 3_600_000;
const overview = (over: Partial<RevenueOverview> = {}): RevenueOverview => ({
  myMonthlyCents: 75_200,
  thisMonth: { totalCents: 84_700, subscriptionsCents: 75_200, donationsCents: 9_500 },
  subscribers: { count: 154, delta: 11 },
  grossCents: 102_400,
  projectCount: 2,
  nextPayoutDate: '2027-01-01T00:00:00.000Z',
  ...over,
});
const projects = (over: Partial<RevenueProjectsResponse> = {}): RevenueProjectsResponse => ({
  items: [
    { scope: 'project', scopeId: 'w1', title: 'Lames de Brume', slug: 'lames-de-brume', role: 'dessinateur', state: 'current', subscriberCount: 87, grossMonthlyCents: 58_400, mySharePct: 50, myMonthlyCents: 29_200 },
    { scope: 'project', scopeId: 'w2', title: "Spectres d'Avril", slug: 'spectres-avril', role: 'scenariste', state: 'left', subscriberCount: null, grossMonthlyCents: null, mySharePct: null, myMonthlyCents: 4_000 },
    { scope: 'project', scopeId: 'w3', title: 'Carnets de la marée', slug: 'carnets-de-la-maree', role: 'scenariste', state: 'deleted', subscriberCount: null, grossMonthlyCents: null, mySharePct: null, myMonthlyCents: 1_500 },
    { scope: 'profile', scopeId: 'acc-me', title: null, slug: null, role: null, state: 'current', subscriberCount: 25, grossMonthlyCents: 14_000, mySharePct: 100, myMonthlyCents: 14_000 },
  ],
  totals: { subscriberCount: 112, grossMonthlyCents: 72_400, myMonthlyCents: 47_200 },
  nextCursor: null,
  ...over,
});
const MONTHS = ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
const trend = (over: Partial<RevenueTrend> = {}): RevenueTrend => ({
  months: MONTHS.map((month, i) => ({ month, myCents: (i + 1) * 10_000 })),
  yearOverYearPct: 132,
  ...over,
});
const byTier = (over: Partial<RevenueByTier> = {}): RevenueByTier => ({
  scope: 'project',
  scopeId: 'w1',
  title: 'Lames de Brume',
  total: 87,
  tiers: [
    { id: 't1', name: 'Lecture', priceCents: 300, subscriberCount: 41, revenueCents: 12_300 },
    { id: 't2', name: 'Atelier', priceCents: 2500, subscriberCount: 5, revenueCents: 12_500 },
  ],
  retentionRate: 96.6,
  churnRate: 3.4,
  ...over,
});
const activity = (over: Partial<RevenueActivityResponse> = {}): RevenueActivityResponse => ({
  items: [
    { id: 'a1', type: 'new_sub', actor: { id: 'f1', displayName: 'Théo Lambert', slug: 'theo', avatar: null }, amountCents: 1200, tierName: 'Mécène', scope: 'project', scopeId: 'w1', scopeTitle: 'Lames de Brume', createdAt: new Date(Date.now() - 2 * HOUR).toISOString() },
    { id: 'a2', type: 'donation', actor: { id: 'f2', displayName: 'Mira Kato', slug: 'mira', avatar: null }, amountCents: 2000, tierName: null, scope: 'project', scopeId: 'w1', scopeTitle: 'Lames de Brume', createdAt: new Date(Date.now() - 5 * HOUR).toISOString() },
    { id: 'a3', type: 'tier_upgrade', actor: null, amountCents: 450, tierName: 'Atelier', scope: 'profile', scopeId: 'acc-me', scopeTitle: null, createdAt: new Date(Date.now() - 26 * HOUR).toISOString() },
    { id: 'a4', type: 'cancellation', actor: { id: 'f4', displayName: 'Lucas Petit', slug: 'lucas', avatar: null }, amountCents: 300, tierName: 'Lecture', scope: 'project', scopeId: 'w1', scopeTitle: 'Lames de Brume', createdAt: new Date(Date.now() - 50 * HOUR).toISOString() },
    { id: 'a5', type: 'refund', actor: { id: 'f2', displayName: 'Mira Kato', slug: 'mira', avatar: null }, amountCents: 500, tierName: null, scope: 'project', scopeId: 'w1', scopeTitle: 'Lames de Brume', createdAt: new Date(Date.now() - 60 * HOUR).toISOString() },
  ],
  nextCursor: null,
  ...over,
});

const renderApercu = () =>
  render(
    <RevenusShell>
      <ApercuClient />
    </RevenusShell>,
  );

describe('« Revenus » › « Aperçu » (MR-5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    nav.pathname = '/revenus';
    session.account = { id: 'acc-me', displayName: 'Yuki Moreau', slug: 'yuki' } as AccountSummary;
    session.loading = false;
    vi.mocked(api.getRevenueOverview).mockResolvedValue(overview());
    vi.mocked(api.getRevenueProjects).mockResolvedValue(projects());
    vi.mocked(api.getRevenueTrend).mockResolvedValue(trend());
    vi.mocked(api.getRevenueByTier).mockResolvedValue(byTier());
    vi.mocked(api.getRevenueActivity).mockResolvedValue(activity());
  });

  it('the header: title, the two actions, the summary line and the tab bar (Aperçu current)', async () => {
    renderApercu();
    expect(screen.getByRole('heading', { level: 1, name: 'Revenus' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Ma page publique/ })).toHaveAttribute('href', '/soutenir/profil/yuki');
    expect(screen.getByRole('link', { name: /Gérer un projet/ })).toHaveAttribute('href', '/projets');
    const summary = await screen.findByTestId('ep-rev-summary');
    expect(summary).toHaveTextContent('2 projets 154 abonnements ma part 752 €/mois prochain versement le 1 janv.');
    expect(summary.textContent).not.toMatch(/·|—/);
    const tabs = screen.getByRole('navigation', { name: 'Revenus' });
    expect(within(tabs).getByRole('link', { name: 'Aperçu' })).toHaveAttribute('aria-current', 'page');
    expect(within(tabs).getByRole('link', { name: 'Aperçu' })).toHaveAttribute('href', '/revenus');
    expect(within(tabs).getByRole('link', { name: 'Ma page de soutien' })).toHaveAttribute('href', '/revenus/ma-page');
    expect(within(tabs).getByRole('link', { name: 'Dons' })).toHaveAttribute('href', '/revenus/dons');
    expect(within(tabs).getByRole('link', { name: 'Dons' })).not.toHaveAttribute('aria-current');
  });

  it('four labelled stat cards; the subscribers delta is announced with its direction', async () => {
    renderApercu();
    const stats = await screen.findByRole('list', { name: 'Chiffres clés' });
    const card = (label: string) => within(stats).getByRole('listitem', { name: label });
    expect(card('Ma part mensuelle')).toHaveTextContent('752 €');
    expect(card('Ma part mensuelle')).toHaveTextContent('réparti sur 2 projets');
    expect(card('Ce mois-ci')).toHaveTextContent('847 €');
    expect(card('Ce mois-ci')).toHaveTextContent('752 € abonnements 95 € dons');
    expect(card('Abonnements')).toHaveTextContent('154');
    expect(within(card('Abonnements')).getByText('en hausse de 11 sur 30 jours')).toBeInTheDocument();
    expect(card('Brut des projets')).toHaveTextContent('1 024 €');
    expect(card('Brut des projets')).toHaveTextContent('avant partage entre membres');
  });

  it('« Mes projets »: a table with its columns, my rows (a project I left shows my part only) and the Total row', async () => {
    renderApercu();
    const table = await screen.findByRole('table', { name: /Mes projets/ });
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Projet', 'Rôle', 'Abonnements', 'Brut /mois', 'Ma part', '= /mois']);
    const rows = within(table).getAllByRole('row');
    expect(rows[1]).toHaveClass('ep-row-hover');
    const cells = (r: HTMLElement) => within(r).getAllByRole('cell').map((c) => c.textContent);
    expect(cells(rows[1])).toEqual(['Lames de Brume', 'Dessin', '87', '584 €', '50 %', '292 €']);
    expect(within(rows[1]).getByRole('link', { name: 'Lames de Brume' })).toHaveAttribute('href', '/soutenir/oeuvre/lames-de-brume');
    expect(cells(rows[2])[1]).toBe('Scénario ancien membre');
    expect(cells(rows[2])[5]).toBe('40 €');
    // A deleted project: my part only, and no link to a page that no longer exists.
    expect(cells(rows[3])[0]).toBe('Carnets de la marée');
    expect(within(rows[3]).queryByRole('link')).not.toBeInTheDocument();
    expect(cells(rows[3])[1]).toBe('Scénario projet supprimé');
    expect(cells(rows[3])[5]).toBe('15 €');
    expect(within(rows[4]).getByRole('link', { name: 'Ma page de soutien' })).toHaveAttribute('href', '/revenus/ma-page');
    expect(cells(rows[5])).toEqual(['Total', '', '112', '724 €', '', '472 €']);
  });

  it('the 8-month chart has its yearly change announced and a table alternative', async () => {
    renderApercu();
    const chart = await screen.findByRole('figure', { name: /Ma part mensuelle/ });
    expect(within(chart).getByText("+132 % sur l'année")).toBeInTheDocument();
    expect(within(chart).getByText('en hausse de 132 % sur un an')).toBeInTheDocument();
    const alt = within(chart).getByRole('table', { name: 'Ma part mensuelle par mois' });
    expect(within(alt).getAllByRole('row')).toHaveLength(8);
    expect(within(alt).getAllByRole('row')[7]).toHaveTextContent('Déc 2026800 €');
    expect(api.getRevenueTrend).toHaveBeenCalledWith(8);
    expect(within(chart).getByText("+132 % sur l'année")).toHaveStyle({ color: 'var(--red-text)' });
  });

  it('a yearly fall reads as such, in the neutral colour (red stays for the rise the design draws)', async () => {
    vi.mocked(api.getRevenueTrend).mockResolvedValue(trend({ yearOverYearPct: -12.5 }));
    renderApercu();
    const chart = await screen.findByRole('figure', { name: /Ma part mensuelle/ });
    expect(within(chart).getByText("−12,5 % sur l'année")).toHaveStyle({ color: 'var(--muted)' });
    expect(within(chart).getByText('en baisse de 12,5 % sur un an')).toBeInTheDocument();
  });

  it('« Par palier »: the project, its subscriptions per tier and the retention', async () => {
    renderApercu();
    const card = await screen.findByRole('region', { name: 'Par palier' });
    expect(card).toHaveTextContent('Lames de Brume 87 abonnements');
    const tiers = within(card).getAllByRole('listitem');
    expect(tiers[0]).toHaveTextContent('Lecture 3 € 123 € sur 30 jours41');
    expect(card).toHaveTextContent('Taux de rétention 96,6 % désabonnements 3,4 %');
  });

  it('« Activité récente »: a list of new subscription, donation, upgrade and cancellation entries', async () => {
    renderApercu();
    const list = await screen.findByRole('list', { name: 'Activité récente' });
    const items = within(list).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Théo Lambert rejoint le palier Mécène');
    expect(items[0]).toHaveTextContent('12 €');
    expect(items[1]).toHaveTextContent('Mira Kato a laissé un don de 20 €');
    expect(items[2]).toHaveTextContent('Une personne passe au palier Atelier');
    expect(items[2]).toHaveTextContent('Ma page de soutien');
    expect(items[3]).toHaveTextContent('Lucas Petit a résilié son abonnement Lecture');
    expect(items[4]).toHaveTextContent('Remboursement de 5 € à Mira Kato'); // MR-7
  });

  it('« Voir plus » pages the projects and the activity on with their cursors', async () => {
    vi.mocked(api.getRevenueActivity)
      .mockResolvedValueOnce(activity({ items: activity().items.slice(0, 1), nextCursor: 'c1' }))
      .mockResolvedValueOnce(activity({ items: activity().items.slice(1, 2), nextCursor: null }));
    const user = userEvent.setup();
    renderApercu();
    const feed = await screen.findByRole('region', { name: 'Activité récente' });
    await user.click(within(feed).getByRole('button', { name: 'Voir plus' }));
    expect(api.getRevenueActivity).toHaveBeenLastCalledWith('c1');
    expect(await within(feed).findByText('Mira Kato')).toBeInTheDocument();
    expect(within(feed).queryByRole('button', { name: 'Voir plus' })).not.toBeInTheDocument();
  });

  it('empty: no project and no revenue yet', async () => {
    vi.mocked(api.getRevenueOverview).mockResolvedValue(overview({ myMonthlyCents: 0, thisMonth: { totalCents: 0, subscriptionsCents: 0, donationsCents: 0 }, subscribers: { count: 0, delta: 0 }, grossCents: 0, projectCount: 0 }));
    vi.mocked(api.getRevenueProjects).mockResolvedValue(projects({ items: [], totals: { subscriberCount: 0, grossMonthlyCents: 0, myMonthlyCents: 0 } }));
    vi.mocked(api.getRevenueTrend).mockResolvedValue(trend({ months: MONTHS.map((month) => ({ month, myCents: 0 })), yearOverYearPct: null }));
    vi.mocked(api.getRevenueByTier).mockResolvedValue(byTier({ scope: 'profile', scopeId: 'acc-me', title: null, total: 0, tiers: [], retentionRate: null, churnRate: null }));
    vi.mocked(api.getRevenueActivity).mockResolvedValue(activity({ items: [] }));
    renderApercu();
    expect(await screen.findByText("Aucun projet pour l'instant")).toBeInTheDocument();
    expect(await screen.findByText("Aucun revenu sur la période pour l'instant")).toBeInTheDocument();
    expect(await screen.findByText("Aucun palier pour l'instant")).toBeInTheDocument();
    expect(await screen.findByText("Aucune activité pour l'instant")).toBeInTheDocument();
    expect(screen.queryByText(/sur l'année/)).not.toBeInTheDocument();
    expect(within(await screen.findByRole('listitem', { name: 'Abonnements' })).getByText('stable sur 30 jours')).toBeInTheDocument();
  });

  it('loading skeletons, then an error with « Réessayer »', async () => {
    vi.mocked(api.getRevenueProjects).mockRejectedValueOnce({ statusCode: 403, message: 'Interdit' });
    renderApercu();
    expect(screen.getByRole('status', { name: 'Chargement des chiffres…' })).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Chargement de la courbe…' })).toBeInTheDocument();
    expect(screen.getByRole('status', { name: "Chargement de l'activité…" })).toBeInTheDocument();
    expect(await screen.findByText('Impossible de charger les projets.')).toBeInTheDocument();
    vi.mocked(api.getRevenueProjects).mockResolvedValueOnce(projects());
    await userEvent.setup().click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByRole('table', { name: /Mes projets/ })).toBeInTheDocument();
  });

  it('signed out: a way to sign in back to this tab, no request', () => {
    session.account = null;
    renderApercu();
    expect(screen.getByRole('link', { name: 'Se connecter' })).toHaveAttribute('href', '/connexion?redirect=/revenus');
    expect(api.getRevenueOverview).not.toHaveBeenCalled();
    expect(api.getRevenueProjects).not.toHaveBeenCalled();
  });
});
