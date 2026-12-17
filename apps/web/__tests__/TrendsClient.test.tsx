import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { trendPeriod, type TrendPeriod, type TrendsResponse } from '@encre-et-plume/shared';

let sp = new URLSearchParams();
const push = vi.fn((url: string) => {
  sp = new URLSearchParams(url.split('?')[1] ?? '');
});
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: push }),
  usePathname: () => '/espace-editeur/tendances',
  useSearchParams: () => sp,
}));
vi.mock('../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/api')>()), getTrends: vi.fn() }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import * as api from '../lib/api';
import TrendsClient from '../components/espace-editeur/TrendsClient';

const data = (over: Partial<TrendsResponse> = {}): TrendsResponse => ({
  period: { from: '2026-11-17', to: '2026-12-16', days: 30, prevFrom: '2026-10-18', prevTo: '2026-11-16' },
  risingGenres: [{ genre: 'Seinen', momentum: 24, reads: 1200, isNew: false }],
  acceleratingTitles: [{ workId: 'w1', slug: 'les-marees', title: 'Les Marées', genre: 'Seinen', acceleration: 58, reads: 340, isNew: false }],
  keyFigures: [
    { key: 'reads', value: 8800, previous: 11000, change: -20 },
    { key: 'works', value: 30, previous: 20, change: 50 },
    { key: 'chapters', value: 3, previous: 0, change: null },
    { key: 'reviews', value: 0, previous: 4, change: null },
    { key: 'creators', value: 12, previous: 6, change: null },
  ],
  dailyReads: [
    { day: '2026-12-14', reads: 40, previous: 10 },
    { day: '2026-12-15', reads: 0, previous: 30 },
    { day: '2026-12-16', reads: 98, previous: 20 },
  ],
  genreShares: [
    { genre: 'Seinen', reads: 900, share: 60 },
    { genre: null, reads: 600, share: 40 },
  ],
  newTalents: [{ creatorId: 'c1', slug: 'nadia', name: 'Nadia Benali', avatar: null, role: 'dessinateur', city: 'Rennes', followersGained: 3 }],
  topRated: [{ workId: 'w9', slug: 'brume', title: 'Brume', genre: 'Josei', average: 4.125, reviews: 4 }],
  talentRegions: [{ region: 'Bretagne', creators: 12 }, { region: 'Occitanie', creators: 1 }],
  formats: [{ format: 'manga', reads: 1250, share: 83 }, { format: 'histoire', reads: 250, share: 17 }],
  ...over,
});
const fr = (n: number) => n.toLocaleString('fr-FR').replace(/\s/g, ' '); // the queries collapse the narrow no-break space
const section = (name: string) => screen.getByRole('region', { name });
const EMPTY = 'Pas encore assez de données sur cette période.';
const noStats = {
  keyFigures: data().keyFigures.map((f) => ({ ...f, value: 0, previous: 0, change: null })),
  dailyReads: data().dailyReads.map((d) => ({ ...d, reads: 0, previous: 0 })),
  genreShares: [],
  newTalents: [],
  topRated: [],
  talentRegions: [],
  formats: [],
};

beforeEach(() => {
  vi.mocked(api.getTrends).mockReset();
  sp = new URLSearchParams();
  push.mockClear();
});
const titles = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ workId: `w${i}`, slug: `t${i}`, title: `Titre ${String(i).padStart(2, '0')}`, genre: 'Seinen', acceleration: 100 - i, reads: (i * 37) % 11, isNew: false }));

describe('TrendsClient (PE-5)', () => {
  it('ranks genres and titles with the delta as text, 30 j by default', async () => {
    vi.mocked(api.getTrends).mockResolvedValue(data());
    render(<TrendsClient />);
    expect(await screen.findByRole('link', { name: 'Les Marées' })).toHaveAttribute('href', '/oeuvre/les-marees');
    expect(screen.getByLabelText('Plus 24 pour cent sur 30 jours')).toBeInTheDocument();
    expect(screen.getByLabelText('Plus 58 pour cent sur 30 jours')).toBeInTheDocument();
    // ten rows shown per list, ten more asked so « Afficher plus » knows whether there are any
    expect(api.getTrends).toHaveBeenCalledWith({ window: 30, genre: [], limit: 20 });
    expect(screen.getByRole('button', { name: '30 j' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Espace édition')).toBeNull(); // Task 23 polish: the side panel names the space
  });

  it('refetches when the window changes, the period in the URL', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getTrends).mockResolvedValue(data());
    const { rerender } = render(<TrendsClient />);
    await screen.findByRole('link', { name: 'Les Marées' });
    expect(screen.getAllByRole('button', { pressed: false }).map((b) => b.textContent)).toEqual(expect.arrayContaining(['7 j', '90 j', '12 mois', 'Personnalisée']));
    await user.click(screen.getByRole('button', { name: '7 j' }));
    expect(push).toHaveBeenLastCalledWith('/espace-editeur/tendances?days=7', { scroll: false });
    rerender(<TrendsClient />);
    expect(api.getTrends).toHaveBeenLastCalledWith({ window: 7, genre: [], limit: 20 });
    expect(await screen.findByRole('button', { name: '7 j' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: '30 j' }));
    expect(push).toHaveBeenLastCalledWith('/espace-editeur/tendances', { scroll: false }); // the default keeps the URL clean
  });

  it('Task 36: period and filters round-trip through the URL; removing a genre chip or a preset keeps the rest', async () => {
    const user = userEvent.setup();
    sp = new URLSearchParams('days=90&genre=seinen,josei&format=manga');
    vi.mocked(api.getTrends).mockResolvedValue(data());
    const { rerender } = render(<TrendsClient />);
    await screen.findByRole('link', { name: 'Les Marées' });
    expect(api.getTrends).toHaveBeenCalledWith({ window: 90, genre: ['seinen', 'josei'], format: 'manga', limit: 20 });
    expect(screen.getByRole('button', { name: '90 j' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^Genre \(2\)/ })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Format' })).toHaveTextContent('Manga');
    const chips = within(screen.getByRole('list', { name: 'Genres choisis' }));
    expect(chips.getAllByRole('listitem').map((c) => c.textContent)).toEqual(['Seinen', 'Josei']);
    await user.click(chips.getAllByRole('button')[0]!);
    expect(push).toHaveBeenLastCalledWith('/espace-editeur/tendances?days=90&genre=josei&format=manga', { scroll: false });
    rerender(<TrendsClient />);
    expect(api.getTrends).toHaveBeenLastCalledWith({ window: 90, genre: ['josei'], format: 'manga', limit: 20 });
    // a filter a section cannot apply says so: the creator accounts opened have no work
    expect(within(section('Chiffres clés')).getByText("Genre et format ne s'appliquent pas à ce chiffre.")).toBeInTheDocument();
  });

  it('Task 36: « Personnalisée » starts from the period on screen; two valid dates apply at once, a bad pair says why', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getTrends).mockResolvedValue(data());
    const { rerender } = render(<TrendsClient />);
    await screen.findByRole('link', { name: 'Les Marées' });
    await user.click(screen.getByRole('button', { name: 'Personnalisée' }));
    const p = trendPeriod({}) as TrendPeriod;
    expect(push).toHaveBeenLastCalledWith(`/espace-editeur/tendances?from=${p.from}&to=${p.to}`, { scroll: false });
    sp = new URLSearchParams('from=2026-12-01&to=2026-12-10');
    rerender(<TrendsClient />);
    expect(api.getTrends).toHaveBeenLastCalledWith({ from: '2026-12-01', to: '2026-12-10', genre: [], limit: 20 });
    expect(screen.getByRole('button', { name: 'Personnalisée' })).toHaveAttribute('aria-pressed', 'true');
    const to = screen.getByLabelText('Au');
    expect(screen.getByLabelText('Du')).toHaveValue('2026-12-01');
    push.mockClear();
    fireEvent.change(to, { target: { value: '2026-11-20' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Le début de la période doit précéder sa fin.');
    expect(push).not.toHaveBeenCalled();
    fireEvent.change(to, { target: { value: '2026-12-05' } });
    expect(push).toHaveBeenLastCalledWith('/espace-editeur/tendances?from=2026-12-01&to=2026-12-05', { scroll: false });
  });

  it('Task 36: a hand-edited URL the API would refuse shows why, with a reset, and asks nothing', async () => {
    const user = userEvent.setup();
    sp = new URLSearchParams('days=14&genre=seinen');
    render(<TrendsClient />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Ces filtres ne sont pas valides.');
    expect(alert).toHaveTextContent('Période inconnue.');
    expect(api.getTrends).not.toHaveBeenCalled();
    await user.click(within(alert).getByRole('button', { name: 'Réinitialiser les filtres' }));
    expect(push).toHaveBeenLastCalledWith('/espace-editeur/tendances', { scroll: false });
  });

  it('Task 36: a ranked list is a table sorted by its server ranking; headers sort on click and Enter', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getTrends).mockResolvedValue(data({ acceleratingTitles: titles(3) }));
    render(<TrendsClient />);
    const table = within(await screen.findByRole('table', { name: 'Titres en accélération' }));
    const names = () => table.getAllByRole('link').map((a) => a.textContent);
    const head = (name: string) => table.getByRole('columnheader', { name: new RegExp(`^${name}`) });
    expect(head('Accélération')).toHaveAttribute('aria-sort', 'descending');
    expect(names()).toEqual(['Titre 00', 'Titre 01', 'Titre 02']);
    await user.click(within(head('Lectures')).getByRole('button'));
    expect(head('Lectures')).toHaveAttribute('aria-sort', 'descending'); // reads 0, 4, 8: largest first
    expect(head('Accélération')).not.toHaveAttribute('aria-sort');
    expect(names()).toEqual(['Titre 02', 'Titre 01', 'Titre 00']);
    within(head('Lectures')).getByRole('button').focus();
    await user.keyboard('{Enter}');
    expect(head('Lectures')).toHaveAttribute('aria-sort', 'ascending');
    expect(names()).toEqual(['Titre 00', 'Titre 01', 'Titre 02']);
    await user.click(within(head('Titre')).getByRole('button'));
    expect(head('Titre')).toHaveAttribute('aria-sort', 'ascending'); // text: A to Z first
  });

  it('Task 36: « Afficher plus » adds ten rows (already loaded) and asks ten beyond; gone when nothing is left', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getTrends).mockResolvedValue(data({ acceleratingTitles: titles(14) }));
    render(<TrendsClient />);
    const region = within(await screen.findByRole('region', { name: 'Titres en accélération' }));
    expect(region.getAllByRole('link')).toHaveLength(10);
    await user.click(region.getByRole('button', { name: 'Afficher plus' }));
    expect(region.getAllByRole('link')).toHaveLength(14);
    expect(api.getTrends).toHaveBeenLastCalledWith({ window: 30, genre: [], limit: 30 });
    expect(region.queryByRole('button', { name: 'Afficher plus' })).toBeNull();
    // the other lists keep their ten
    expect(within(section('Genres en hausse')).queryByRole('button', { name: 'Afficher plus' })).toBeNull();
  });

  it('Task 36: the sections come from the shared components (the admin page renders the same ones)', () => {
    const src = readFileSync(join(__dirname, '../components/espace-editeur/TrendsClient.tsx'), 'utf8');
    expect(src).toContain("from '../stats/TrendsSections'");
    expect(src).toContain("from '../stats/TrendsToolbar'");
    expect(src).not.toContain('exportHref'); // publishers keep the screen view
  });

  it('shows « Nouveau » for a title with no reads before, and a line for the empty section', async () => {
    vi.mocked(api.getTrends).mockResolvedValue(
      data({ risingGenres: [], acceleratingTitles: [{ workId: 'w2', slug: 'neuf', title: 'Neuf', genre: 'Josei', acceleration: 900, reads: 50, isNew: true }] }),
    );
    render(<TrendsClient />);
    const titles = within(await screen.findByRole('region', { name: 'Titres en accélération' }));
    expect(titles.getByText('Nouveau')).toBeInTheDocument();
    expect(titles.queryByText(/900/)).not.toBeInTheDocument();
    expect(screen.getByText('Aucun genre en hausse sur cette période.')).toBeInTheDocument();
  });

  it('empty state: every statistic says so on its own, the lists keep their lines', async () => {
    vi.mocked(api.getTrends).mockResolvedValue(data({ risingGenres: [], acceleratingTitles: [], ...noStats }));
    render(<TrendsClient />);
    expect(await screen.findByText('Aucun genre en hausse sur cette période.')).toBeInTheDocument();
    expect(screen.getByText('Aucun titre en accélération sur cette période.')).toBeInTheDocument();
    for (const name of ['Lectures par jour', 'Part des lectures par genre', 'Nouveaux talents', 'Les mieux notées', 'Où sont les talents', 'Formats']) {
      expect(within(section(name)).getByText(EMPTY)).toBeInTheDocument();
    }
    expect(screen.queryByRole('img')).toBeNull(); // no empty chart
    // the key figures still read 0, never a dash
    expect(within(section('Chiffres clés')).getAllByText('0')).toHaveLength(5);
    expect(within(section('Chiffres clés')).getAllByText('contre aucune sur les 30 jours précédents')).toHaveLength(2); // lectures, œuvres
    expect(within(section('Chiffres clés')).getAllByText('contre aucun sur les 30 jours précédents')).toHaveLength(3);
    expect(screen.queryByText('—')).toBeNull();
  });

  it('chiffres clés: each figure over the window, the real change, the previous value in words under 10', async () => {
    vi.mocked(api.getTrends).mockResolvedValue(data());
    render(<TrendsClient />);
    const band = within(await screen.findByRole('region', { name: 'Chiffres clés' }));
    const tile = (label: string) => band.getByText(label).closest('div') as HTMLElement;
    expect(within(tile('Lectures')).getByText(fr(8800))).toBeInTheDocument();
    expect(within(tile('Lectures')).getByLabelText('Moins 20 pour cent par rapport aux 30 jours précédents')).toHaveTextContent('−20 %');
    // 20 then 30: +50 %
    expect(within(tile('Nouvelles œuvres')).getByLabelText('Plus 50 pour cent par rapport aux 30 jours précédents')).toHaveTextContent('+50 %');
    // 0 then 3, 4 then 0, 6 then 12: the previous value in words, no percentage
    expect(tile('Nouveaux chapitres')).toHaveTextContent('contre aucun sur les 30 jours précédents');
    expect(tile('Nouveaux avis')).toHaveTextContent('contre 4 sur les 30 jours précédents');
    expect(tile("Nouveaux comptes d'artistes")).toHaveTextContent('12contre 6 sur les 30 jours précédents');
    for (const label of ['Nouveaux chapitres', 'Nouveaux avis', "Nouveaux comptes d'artistes"]) expect(tile(label)).not.toHaveTextContent('%');
    expect(band.queryByText('Nouveau')).toBeNull();
  });

  it('lectures par jour: one bar per day, the previous window outlined, a text summary and a hidden table', async () => {
    vi.mocked(api.getTrends).mockResolvedValue(data());
    render(<TrendsClient />);
    const chart = await screen.findByRole('group', { name: /138 lectures sur 30 jours, contre 60 sur les 30 jours précédents/ });
    expect(chart).toHaveAccessibleName(expect.stringContaining('Jour le plus lu : 16 déc. (98 lectures)'));
    // Task 36: the shared chart kit, one named bar per day with its hover
    expect(within(chart).getAllByRole('img').map((b) => b.getAttribute('aria-label'))).toEqual([
      '14 déc. : 40 lectures, période précédente : 10',
      '15 déc. : 0 lecture, période précédente : 30',
      '16 déc. : 98 lectures, période précédente : 20',
    ]);
    await userEvent.setup().hover(within(chart).getAllByRole('img')[2]!);
    expect(screen.getByRole('tooltip')).toHaveTextContent('16 déc.98 lecturesPériode précédente : 20');
    expect(chart.querySelectorAll('.st-yaxis text')).toHaveLength(6); // 0, 20 … 100
    const table = within(within(section('Lectures par jour')).getByRole('table', { name: 'Lectures par jour' }));
    expect(table.getAllByRole('row')).toHaveLength(4); // head + 3 days
    expect(table.getByRole('row', { name: /16 déc\. 98 20/ })).toBeInTheDocument();
  });

  it('part des lectures par genre and formats: percentages with « Autres », labelled formats', async () => {
    vi.mocked(api.getTrends).mockResolvedValue(data());
    render(<TrendsClient />);
    const genres = within(await screen.findByRole('region', { name: 'Part des lectures par genre' }));
    expect(genres.getByRole('listitem', { name: /^Seinen/ })).toHaveTextContent(`60 % ${fr(900)} lectures`);
    expect(genres.getByRole('listitem', { name: /^Autres/ })).toHaveTextContent('40 %');
    const formats = within(section('Formats'));
    expect(formats.getByRole('listitem', { name: /^Manga/ })).toHaveTextContent(`83 % ${fr(1250)} lectures`);
    expect(formats.getByRole('listitem', { name: /^Histoire/ })).toHaveTextContent('17 %');
  });

  it('nouveaux talents, les mieux notées, où sont les talents', async () => {
    vi.mocked(api.getTrends).mockResolvedValue(data());
    render(<TrendsClient />);
    const talents = within(await screen.findByRole('region', { name: 'Nouveaux talents' }));
    const row = within(talents.getByRole('link', { name: 'Nadia Benali' }).closest('tr') as HTMLElement);
    expect(talents.getByRole('link', { name: 'Nadia Benali' })).toHaveAttribute('href', '/nadia');
    expect(row.getByText('Dessin')).toBeInTheDocument();
    expect(row.getByText('Rennes')).toBeInTheDocument();
    expect(row.getByText('+3')).toBeInTheDocument();
    const rated = within(section('Les mieux notées'));
    expect(rated.getByRole('link', { name: 'Brume' })).toHaveAttribute('href', '/oeuvre/brume');
    expect(rated.getByRole('link', { name: 'Brume' }).closest('tr')).toHaveTextContent('BrumeJosei4,1 / 54');
    expect(rated.getByText('Avis publiés sur la période')).toBeInTheDocument(); // Task 36: the period applies
    const regions = within(section('Où sont les talents'));
    expect(regions.getByText('Bretagne').closest('tr')).toHaveTextContent('12 artistes');
    expect(regions.getByText('Occitanie').closest('tr')).toHaveTextContent('1 artiste');
    expect(regions.getByText('En France, à ce jour : la période ne s\'applique pas')).toBeInTheDocument(); // a stock
  });

  it('layout: full-width blocks, the figures and the sections in their own grids, nothing shrink-wrapped', async () => {
    vi.mocked(api.getTrends).mockResolvedValue(data());
    const { container } = render(<TrendsClient />);
    await screen.findByRole('region', { name: 'Chiffres clés' });
    const body = container.querySelector('.ed-body') as HTMLElement;
    expect(body).toHaveClass('tr-body');
    expect(body.style.flexDirection).toBe(''); // the stylesheet owns the layout, no inline override to fight it
    expect(section('Chiffres clés').querySelector('dl')).toHaveClass('tr-kpis');
    expect(section('Part des lectures par genre').parentElement).toHaveClass('tr-grid');
    expect(section('Formats').parentElement).toHaveClass('tr-grid');
    expect(section('Lectures par jour').parentElement).toBe(body); // full width, outside the two-column grid
    const css = readFileSync(join(__dirname, '../components/stats/stats.css'), 'utf8');
    // two classes outrank the dashboard's desktop `.ed-body { flex-direction: row; align-items: flex-start }`
    expect(css).toMatch(/\.ed-body\.tr-body \{[^}]*flex-direction: column;[^}]*align-items: stretch;/);
    expect(css).toMatch(/\.tr-kpis \{[^}]*display: grid;[^}]*grid-template-columns: repeat\(auto-fit, minmax\(min\(100%, 180px\), 1fr\)\);/);
    expect(css).toMatch(/\.tr-grid \{[^}]*display: grid;[^}]*grid-template-columns: minmax\(0, 1fr\);/);
    // desktop: the five figures always in one row (the side panel leaves ~690 to ~1100px), every other section in two columns
    expect(css).toMatch(/@media \(min-width: 1024px\) \{\s*\.tr-kpis \{\s*grid-template-columns: repeat\(5, minmax\(0, 1fr\)\);\s*\}\s*\.tr-grid \{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
  });

  it('error with a retry', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getTrends).mockRejectedValueOnce({ statusCode: 403, message: 'Interdit' }).mockResolvedValue(data());
    render(<TrendsClient />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Impossible de charger les tendances.');
    await user.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByRole('link', { name: 'Les Marées' })).toBeInTheDocument();
  });

  it('Task 36 fix: sections are h3 under the page h2; a period across two years dates its days with the year', async () => {
    vi.mocked(api.getTrends).mockResolvedValue(
      data({
        period: { from: '2025-12-31', to: '2026-01-02', days: 3, prevFrom: '2025-12-28', prevTo: '2025-12-30' },
        dailyReads: [
          { day: '2025-12-31', reads: 4, previous: 1 },
          { day: '2026-01-01', reads: 0, previous: 2 },
          { day: '2026-01-02', reads: 9, previous: 3 },
        ],
      }),
    );
    render(<TrendsClient />);
    expect(await screen.findByRole('heading', { level: 3, name: 'Lectures par jour' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Tendances']);
    const chart = within(section('Lectures par jour'));
    expect(chart.getAllByRole('img').map((b) => b.getAttribute('aria-label'))).toEqual([
      '31 déc. 2025 : 4 lectures, période précédente : 1',
      '1 janv. 2026 : 0 lecture, période précédente : 2',
      '2 janv. 2026 : 9 lectures, période précédente : 3',
    ]);
  });
});
