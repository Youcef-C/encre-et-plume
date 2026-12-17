import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { trendPeriod, type AdminStats, type TrendPeriod, type TrendsResponse } from '@encre-et-plume/shared';
import StatsAdmin from '../components/admin/StatsAdmin';
import { ADMIN_SECTIONS } from '../components/admin/sections';

let sp = new URLSearchParams();
const push = vi.fn((url: string) => {
  sp = new URLSearchParams(url.split('?')[1] ?? '');
});
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: push }),
  usePathname: () => '/admin/statistiques',
  useSearchParams: () => sp,
}));
const api = vi.hoisted(() => ({ getAdminStats: vi.fn(), getAdminTrends: vi.fn(), getTrends: vi.fn() }));
vi.mock('../lib/api', async (orig) => ({ ...(await orig<typeof import('../lib/api')>()), ...api }));

const n = (s: string | null | undefined) => (s ?? '').replace(/\s/g, ' ');
/** A preset ends yesterday (the page reads « sur N jours »); any other range is a custom one (« du … au … »). */
const period = (days: number, from?: string, to?: string): TrendPeriod =>
  from && to ? { from, to, days, prevFrom: '2026-10-15', prevTo: '2026-11-13' } : (trendPeriod({ window: String(days) }) as TrendPeriod);
const EMPTY = 'Pas encore assez de données sur cette période.';
const days = Array.from({ length: 30 }, (_, i) => ({ day: new Date(Date.UTC(2026, 10, 14 + i)).toISOString().slice(0, 10), visits: 10, uniques: 5, reads: 2, signups: 1 }));
const stats: AdminStats = {
  period: period(30),
  users: 1240, works: 87, reads: 52000, contestsActive: 2, reports: { open: 3, resolved: 11 },
  funnel: { registered: 1240, contributors: 310, creators: 124, publishedAuthors: 62 },
  topWorks: [{ id: 'w1', slug: 'neon-sutra', title: 'Néon Sutra', readCount: 9000, likeCount: 400, favoriteCount: 120, reviewCount: 30, comments: 80, interactionRate: 7.0 }],
  topGenres: [{ genre: 'Seinen', works: 12, reads: 30000 }, { genre: 'Josei', works: 4, reads: 8000 }],
  publications: days.map((d, i) => ({ day: d.day, works: i === 29 ? 1 : 0, chapters: i === 29 ? 3 : i === 2 ? 2 : 0, illustrations: i === 2 ? 4 : 0 })),
  series: days, signupConversion: 20, generatedAt: '2026-12-14T10:00:00.000Z',
};
const trends: TrendsResponse = {
  period: period(30),
  risingGenres: [{ genre: 'Seinen', momentum: 24, reads: 1200, isNew: false }],
  acceleratingTitles: [{ workId: 'w1', slug: 'les-marees', title: 'Les Marées', genre: 'Seinen', acceleration: 58, reads: 340, isNew: false }],
  keyFigures: (['reads', 'works', 'chapters', 'reviews', 'creators'] as const).map((key) => ({ key, value: 12, previous: 10, change: 20 })),
  dailyReads: [{ day: '2026-12-12', reads: 40, previous: 10 }, { day: '2026-12-13', reads: 214, previous: 20 }],
  genreShares: [{ genre: 'Seinen', reads: 900, share: 100 }],
  newTalents: [{ creatorId: 'c1', slug: 'nadia', name: 'Nadia Benali', avatar: null, role: 'dessinateur', city: 'Rennes', followersGained: 3 }],
  topRated: [{ workId: 'w9', slug: 'brume', title: 'Brume', genre: 'Josei', average: 4.125, reviews: 4 }],
  talentRegions: [{ region: 'Bretagne', creators: 12 }],
  formats: [{ format: 'manga', reads: 900, share: 100 }],
};
const TENDANCES = ['Chiffres clés', 'Lectures par jour', 'Part des lectures par genre', 'Formats', 'Genres en hausse', 'Titres en accélération', 'Nouveaux talents', 'Les mieux notées', 'Où sont les talents'];

beforeEach(() => {
  sp = new URLSearchParams();
  push.mockClear();
  api.getAdminStats.mockReset().mockResolvedValue(stats);
  api.getAdminTrends.mockReset().mockResolvedValue(trends);
  api.getTrends.mockReset().mockResolvedValue(trends);
});

describe('StatsAdmin (AD-7)', () => {
  it('is an admin-only section', () => {
    expect(ADMIN_SECTIONS.find((s) => s.href === '/admin/statistiques')).toMatchObject({ label: 'Statistiques', roles: ['admin'] });
  });

  it('shows label + value pairs, lifetime ones said so, and the funnel as a bar list over the accounts opened in the period', async () => {
    const user = userEvent.setup();
    render(<StatsAdmin />);
    const kpis = await screen.findByLabelText('Chiffres clés de la plateforme');
    expect(kpis).toHaveClass('tr-kpis'); // one row from 1024px, like Tendances
    expect(within(kpis).getByText('Comptes').nextElementSibling).toHaveTextContent('1 240');
    // lifetime, a measure of its own: never a second « Lectures » beside the period's
    expect(within(kpis).getByText('Lectures depuis le lancement').nextElementSibling).toHaveTextContent('52 000');
    expect(within(kpis).queryByText('Lectures')).toBeNull();
    expect(within(kpis).getByText('Signalements ouverts').nextElementSibling).toHaveTextContent('3');
    expect(within(kpis).getByText('Signalements ouverts').nextElementSibling).toHaveTextContent('11 résolus');
    expect(screen.getByText("Chiffres à ce jour : la période ne s'applique pas.")).toBeInTheDocument();
    const funnel = within(screen.getByRole('region', { name: 'Part des comptes qui publient' }));
    expect(funnel.getByText('Comptes ouverts sur la période')).toBeInTheDocument();
    const publication = funnel.getByRole('listitem', { name: n('Publication : 62 comptes, 5 % des comptes ouverts') });
    expect(n(publication.textContent)).toContain('62 (5 %)');
    await user.hover(publication);
    expect(n(screen.getByRole('tooltip').textContent)).toBe('Publication62 comptes, 5 % des comptes ouverts');
    expect(publication.querySelector('.st-hfill')).toHaveAttribute('fill', 'var(--red)');
    expect(funnel.getByText('au moins un commentaire ou un avis')).toBeInTheDocument();
    expect(screen.getByText('Néon Sutra')).toBeInTheDocument();
  });

  it('sums the series, charts visits, unique visits and reads per day, and lists the last 7 days', async () => {
    const user = userEvent.setup();
    render(<StatsAdmin />);
    const audience = await screen.findByLabelText('Audience sur 30 jours', { selector: 'dl' });
    expect(within(audience).getByText('Visites').nextElementSibling).toHaveTextContent('300');
    expect(within(audience).getByText('Inscriptions').nextElementSibling).toHaveTextContent('20 % des visites uniques');
    expect(within(screen.getByRole('table', { name: 'Les 7 derniers jours' })).getAllByRole('row')).toHaveLength(8);
    const visits = screen.getByRole('group', { name: '300 visites sur 30 jours' });
    expect(within(visits).getAllByRole('img')).toHaveLength(30);
    expect(screen.getByRole('group', { name: '150 visites uniques sur 30 jours' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '60 lectures sur 30 jours' })).toBeInTheDocument();
    await user.hover(within(visits).getAllByRole('img')[29]!);
    expect(n(screen.getByRole('tooltip').textContent)).toBe('13 déc.10 visites');
    expect(screen.getByRole('table', { name: 'Visites par jour' }).parentElement).toHaveClass('sr-only');
  });

  it('2026-08-05 addendum: top genres, interaction rate per work, publications per day and per type', async () => {
    render(<StatsAdmin />);
    // Over the period (the API reads the F-23 rollup), like the other figures.
    const genres = await screen.findByRole('table', { name: 'Genres les plus lus sur 30 jours' });
    expect(within(genres).getAllByRole('row').map((r) => r.textContent!.replace(/\s/g, ' '))).toEqual(['GenreŒuvres luesLectures', 'Seinen1230 000', 'Josei48 000']);
    const work = screen.getByText('Néon Sutra').closest('li')!;
    expect(work).toHaveTextContent('120 favoris');
    expect(work).toHaveTextContent('30 avis');
    expect(work).toHaveTextContent('80 commentaires');
    expect(work).toHaveTextContent("7 % d'interaction");
    // Task 36 fix: the period's reads and interactions, not lifetime counters
    expect(within(screen.getByRole('region', { name: 'Œuvres les plus lues sur 30 jours' })).getByText('Lectures et interactions de la période')).toBeInTheDocument();
    const totals = screen.getByLabelText('Publications sur 30 jours', { selector: 'dl' });
    expect(within(totals).getByText('Chapitres').nextElementSibling).toHaveTextContent('5');
    expect(within(totals).getByText('Illustrations').nextElementSibling).toHaveTextContent('4');
    // Only the days with a publication, newest first.
    const table = screen.getByRole('table', { name: 'Publications par jour' });
    expect(within(table).getAllByRole('row')).toHaveLength(3);
  });

  it('renders zeros plainly', async () => {
    api.getAdminStats.mockResolvedValue({ ...stats, users: 0, works: 0, reads: 0, topWorks: [], topGenres: [], signupConversion: null, series: days.map((d) => ({ ...d, visits: 0, uniques: 0, reads: 0, signups: 0 })), publications: days.map((d) => ({ day: d.day, works: 0, chapters: 0, illustrations: 0 })) });
    render(<StatsAdmin />);
    expect(await screen.findByText('Aucune visite')).toBeInTheDocument();
    expect(screen.getByText('Aucune publication sur 30 jours.')).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Genres les plus lus sur 30 jours' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /Œuvres les plus lues/ })).not.toBeInTheDocument();
    // a series with nothing in it says so instead of a bare axis reading « 0 »; its summary and table stay
    const audience = within(screen.getByRole('region', { name: 'Audience sur 30 jours' }));
    expect(audience.getAllByText(EMPTY)).toHaveLength(3);
    expect(audience.queryAllByRole('img')).toHaveLength(0);
    expect(audience.getByText('0 visite sur 30 jours')).toHaveClass('sr-only');
    expect(audience.getByRole('table', { name: 'Visites par jour' })).toBeInTheDocument();
  });

  it('shows a skeleton then an error with retry on a terminal failure', async () => {
    api.getAdminStats.mockRejectedValueOnce({ statusCode: 403 });
    render(<StatsAdmin />);
    expect(screen.getByRole('status', { name: 'Chargement des statistiques' })).toBeInTheDocument();
    const retry = await screen.findByRole('button', { name: 'Réessayer' });
    await userEvent.setup().click(retry);
    expect(await screen.findByLabelText('Chiffres clés de la plateforme')).toBeInTheDocument();
  });
});

describe('StatsAdmin, Task 36: everything Tendances shows, and more', () => {
  it('renders every Tendances section, from the shared components, under the same period control', async () => {
    render(<StatsAdmin />);
    await screen.findByRole('link', { name: 'Les Marées' });
    for (const name of TENDANCES) expect(screen.getByRole('region', { name })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '30 j' })).toHaveAttribute('aria-pressed', 'true');
    for (const name of ['7 j', '90 j', '12 mois', 'Personnalisée']) expect(screen.getByRole('button', { name })).toBeInTheDocument();
    expect(api.getAdminTrends).toHaveBeenCalledWith({ window: 30, genre: [], limit: 20 });
    expect(api.getAdminStats).toHaveBeenCalledWith(expect.objectContaining({ window: 30 }));
    // fix 2: the admin scope endpoint, never the publisher view
    expect(api.getTrends).not.toHaveBeenCalled();
    const src = readFileSync(join(__dirname, '../components/admin/StatsAdmin.tsx'), 'utf8');
    expect(src).toContain("from '../stats/TrendsSections'");
    expect(src).toContain("from '../stats/TrendsToolbar'");
  });

  it('the period reaches both requests and every heading: a preset, 12 months, custom dates', async () => {
    sp = new URLSearchParams('days=90');
    api.getAdminStats.mockResolvedValue({ ...stats, period: period(90) });
    const { unmount } = render(<StatsAdmin />);
    expect(await screen.findByLabelText('Audience sur 90 jours', { selector: 'dl' })).toBeInTheDocument();
    expect(api.getAdminStats).toHaveBeenCalledWith(expect.objectContaining({ window: 90 }));
    expect(api.getAdminTrends).toHaveBeenCalledWith(expect.objectContaining({ window: 90 }));
    unmount();

    sp = new URLSearchParams('days=365');
    api.getAdminStats.mockResolvedValue({ ...stats, period: period(365) });
    const second = render(<StatsAdmin />);
    expect(await screen.findByRole('region', { name: 'Publications sur 12 mois' })).toBeInTheDocument();
    // a period across two years dates its days with the year
    expect(within(screen.getByRole('table', { name: 'Les 7 derniers jours' })).getByText(n('13 déc. 2026'))).toBeInTheDocument();
    second.unmount();

    sp = new URLSearchParams('from=2026-12-01&to=2026-12-10');
    api.getAdminStats.mockResolvedValue({ ...stats, period: period(10, '2026-12-01', '2026-12-10') });
    render(<StatsAdmin />);
    expect(await screen.findByRole('region', { name: n('Audience du 1 déc. 2026 au 10 déc. 2026') })).toBeInTheDocument();
    expect(api.getAdminStats).toHaveBeenLastCalledWith(expect.objectContaining({ from: '2026-12-01', to: '2026-12-10' }));
  });

  it('exports: the daily series and each ranked list, over the period and the filters', async () => {
    sp = new URLSearchParams('days=7&genre=seinen&format=manga');
    render(<StatsAdmin />);
    await screen.findByRole('link', { name: 'Les Marées' });
    const links = screen.getAllByRole('link', { name: 'Exporter (CSV)' });
    expect(links.map((a) => a.getAttribute('href')!.replace(/^.*\/admin/, '/admin'))).toEqual(
      ['daily', 'genres', 'titles', 'talents', 'rated', 'regions'].map((l) => `/admin/stats/trends/export?list=${l}&window=7&genre=seinen&format=manga`),
    );
    for (const a of links) expect(a).toHaveAttribute('download');
    // the filters reach the platform figures they can narrow (reads, genres and works), and the note names the others
    expect(api.getAdminStats).toHaveBeenCalledWith(expect.objectContaining({ window: 7, genre: ['seinen'], format: 'manga' }));
    expect(screen.getByText('Genre et format filtrent les lectures, les genres et les œuvres les plus lus, pas les visites, les inscriptions, les publications ni les comptes.')).toBeInTheDocument();
  });

  it('a hand-edited period: one explanation with the reset, no request', async () => {
    sp = new URLSearchParams('from=2026-12-10&to=2026-12-01');
    render(<StatsAdmin />);
    const alerts = await screen.findAllByRole('alert');
    expect(alerts.some((a) => a.textContent!.includes('Le début de la période doit précéder sa fin.'))).toBe(true);
    expect(screen.getByRole('button', { name: 'Réinitialiser les filtres' })).toBeInTheDocument();
    expect(api.getAdminStats).not.toHaveBeenCalled();
    expect(api.getAdminTrends).not.toHaveBeenCalled();
  });

  it('headings nest: the page h2, the parts h3, their sections h4, the audience charts h5', async () => {
    render(<StatsAdmin />);
    await screen.findByRole('link', { name: 'Les Marées' });
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Statistiques']);
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Plateforme', 'Tendances']);
    for (const name of ['Audience sur 30 jours', 'Part des comptes qui publient', ...TENDANCES]) expect(screen.getByRole('heading', { level: 4, name })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 5 }).map((h) => h.textContent)).toEqual(['Visites par jour', 'Visites uniques par jour', 'Lectures par jour']);
  });

  it('the period label comes from the figures shown, so a loading period never mislabels them', async () => {
    sp = new URLSearchParams('from=2026-12-01&to=2026-12-10'); // the URL already says custom; the figures are still 30 days
    render(<StatsAdmin />);
    expect(await screen.findByRole('region', { name: 'Audience sur 30 jours' })).toBeInTheDocument();
  });
});
