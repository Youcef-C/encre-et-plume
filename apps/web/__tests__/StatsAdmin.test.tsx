import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminStats } from '@encre-et-plume/shared';
import StatsAdmin from '../components/admin/StatsAdmin';
import { ADMIN_SECTIONS } from '../components/admin/sections';

const api = vi.hoisted(() => ({ getAdminStats: vi.fn() }));
vi.mock('../lib/api', () => api);

const days = Array.from({ length: 30 }, (_, i) => ({ day: `2026-11-${String(14 + i).padStart(2, '0')}`, visits: 10, uniques: 5, reads: 2, signups: 1 }));
const stats: AdminStats = {
  period: { from: '2026-11-14', to: '2026-12-13', days: 30, prevFrom: '2026-10-15', prevTo: '2026-11-13' },
  users: 1240, works: 87, reads: 52000, contestsActive: 2, reports: { open: 3, resolved: 11 },
  funnel: { registered: 1240, contributors: 310, creators: 124, publishedAuthors: 62 },
  topWorks: [{ id: 'w1', slug: 'neon-sutra', title: 'Néon Sutra', readCount: 9000, likeCount: 400, favoriteCount: 120, reviewCount: 30, comments: 80, interactionRate: 7.0 }],
  topGenres: [{ genre: 'Seinen', works: 12, reads: 30000 }, { genre: 'Josei', works: 4, reads: 8000 }],
  publications: days.map((d, i) => ({ day: d.day, works: i === 29 ? 1 : 0, chapters: i === 29 ? 3 : i === 2 ? 2 : 0, illustrations: i === 2 ? 4 : 0 })),
  series: days, signupConversion: 20, generatedAt: '2026-12-14T10:00:00.000Z',
};

beforeEach(() => api.getAdminStats.mockReset().mockResolvedValue(stats));

describe('StatsAdmin (AD-7)', () => {
  it('is an admin-only section', () => {
    expect(ADMIN_SECTIONS.find((s) => s.href === '/admin/statistiques')).toMatchObject({ label: 'Statistiques', roles: ['admin'] });
  });

  it('shows label + value pairs and the three funnel figures', async () => {
    render(<StatsAdmin />);
    const kpis = await screen.findByLabelText('Chiffres clés');
    expect(within(kpis).getByText('Comptes').nextElementSibling).toHaveTextContent('1 240');
    expect(within(kpis).getByText('Signalements ouverts').nextElementSibling).toHaveTextContent('3');
    expect(within(kpis).getByText('Signalements ouverts').nextElementSibling).toHaveTextContent('11 résolus');
    const funnel = screen.getByLabelText('Entonnoir des comptes');
    expect(within(funnel).getByText('Publication').nextElementSibling).toHaveTextContent('5 % des comptes');
    expect(screen.getByText('Néon Sutra')).toBeInTheDocument();
  });

  it('sums the 30-day series and lists the last 7 days', async () => {
    render(<StatsAdmin />);
    const audience = await screen.findByLabelText('Audience sur 30 jours', { selector: 'dl' });
    expect(within(audience).getByText('Visites').nextElementSibling).toHaveTextContent('300');
    expect(within(audience).getByText('Inscriptions').nextElementSibling).toHaveTextContent('20 % des visites uniques');
    expect(within(screen.getByRole('table', { name: 'Les 7 derniers jours' })).getAllByRole('row')).toHaveLength(8);
  });

  it('2026-08-05 addendum: top genres, interaction rate per work, publications per day and per type', async () => {
    render(<StatsAdmin />);
    // Over the 30-day window (the API reads the F-23 rollup), like the other figures.
    const genres = await screen.findByRole('table', { name: 'Genres les plus lus sur 30 jours' });
    expect(within(genres).getAllByRole('row').map((r) => r.textContent!.replace(/\s/g, ' '))).toEqual(['GenreŒuvres luesLectures', 'Seinen1230 000', 'Josei48 000']);
    const work = screen.getByText('Néon Sutra').closest('li')!;
    expect(work).toHaveTextContent('120 favoris');
    expect(work).toHaveTextContent('30 avis');
    expect(work).toHaveTextContent('80 commentaires');
    expect(work).toHaveTextContent("7 % d'interaction");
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
    expect(screen.queryByText('Œuvres les plus lues')).not.toBeInTheDocument();
  });

  it('shows a skeleton then an error with retry on a terminal failure', async () => {
    api.getAdminStats.mockRejectedValueOnce({ statusCode: 403 });
    render(<StatsAdmin />);
    expect(screen.getByRole('status', { name: 'Chargement des statistiques' })).toBeInTheDocument();
    const retry = await screen.findByRole('button', { name: 'Réessayer' });
    await userEvent.setup().click(retry);
    expect(await screen.findByLabelText('Chiffres clés')).toBeInTheDocument();
  });
});
