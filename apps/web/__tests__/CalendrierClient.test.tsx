import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReleaseItem } from '@encre-et-plume/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return { ...actual, getReleases: vi.fn(), setReleaseFollow: vi.fn() };
});
const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => <a href={href} {...rest}>{children}</a>,
}));
const session = vi.hoisted(() => ({ account: null as null | { id: string }, loading: false }));
vi.mock('../lib/session', () => ({ useSession: () => ({ account: session.account, loading: session.loading }) }));

import * as api from '../lib/api';
import CalendrierClient from '../components/calendrier/CalendrierClient';

const at = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
const item = (o: Partial<ReleaseItem> = {}): ReleaseItem => ({
  chapterId: 'c1', chapterNumber: 13, chapterTitle: 'Le seuil', workId: 'w1', workSlug: 'lames-de-brume', workTitle: 'Lames de Brume', cover: null,
  genre: 'Seinen', format: 'Manga', is18plus: false, premium: false, releaseAt: at(1), status: 'scheduled', isFollowed: false, ...o,
});

describe('CalendrierClient (DR-15)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    session.account = null;
    session.loading = false;
    vi.mocked(api.getReleases).mockResolvedValue({ items: [item()], truncated: false, contests: [] });
    vi.mocked(api.setReleaseFollow).mockResolvedValue(undefined);
  });

  it('shows the week view: title, tz line, a release as one link with a full accessible name', async () => {
    render(<CalendrierClient />);
    expect(screen.getByRole('heading', { level: 1, name: 'Calendrier des sorties' })).toBeInTheDocument();
    expect(screen.getByText('Les horaires sont affichés dans votre fuseau horaire.')).toBeInTheDocument();
    const link = await screen.findByRole('link', { name: /Lames de Brume, chapitre 13, Le seuil, le .* à \d\d:\d\d/ });
    expect(link).toHaveAttribute('href', '/oeuvre/lames-de-brume');
    expect(screen.queryByRole('button', { name: 'Mes séries' })).not.toBeInTheDocument();
    const q = vi.mocked(api.getReleases).mock.calls[0]![0];
    expect(q.scope).toBe('all');
  });

  it('a released chapter opens the reader; a premium one is shown locked and links to the work page, never the reader', async () => {
    vi.mocked(api.getReleases).mockResolvedValue({
      items: [item({ status: 'published', releaseAt: at(0) }), item({ chapterId: 'c2', workId: 'w2', workSlug: 'onibi', workTitle: 'Onibi', premium: true, status: 'published', releaseAt: at(0) })],
      truncated: false, contests: [],
    });
    render(<CalendrierClient />);
    expect(await screen.findByRole('link', { name: /Lames de Brume, chapitre 13/ })).toHaveAttribute('href', '/lecteur/lames-de-brume?chapitre=13');
    expect(screen.getByRole('link', { name: /Onibi.*premium verrouillé/ })).toHaveAttribute('href', '/oeuvre/onibi');
    expect(screen.getAllByText('Premium')).toHaveLength(1);
  });

  it('empty period names the week and links to Découvrir', async () => {
    vi.mocked(api.getReleases).mockResolvedValue({ items: [], truncated: false, contests: [] });
    render(<CalendrierClient />);
    expect(await screen.findByText('Aucune sortie programmée cette semaine')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Découvrir' })).toHaveAttribute('href', '/decouvrir');
  });

  it('rows have no follow toggle', async () => {
    session.account = { id: 'me' };
    render(<CalendrierClient />);
    await screen.findByRole('link', { name: /Lames de Brume/ });
    expect(screen.queryByRole('button', { name: /Suivre les sorties/ })).not.toBeInTheDocument();
    expect(api.setReleaseFollow).not.toHaveBeenCalled();
  });

  it('signed in: « Mes séries » refetches with scope=mine; its empty state points to Ma liste', async () => {
    session.account = { id: 'me' };
    const user = userEvent.setup();
    render(<CalendrierClient />);
    await screen.findByRole('link', { name: /Lames de Brume/ });
    vi.mocked(api.getReleases).mockResolvedValue({ items: [], truncated: false, contests: [] });
    await user.click(screen.getByRole('button', { name: 'Mes séries' }));
    await waitFor(() => expect(vi.mocked(api.getReleases).mock.calls.at(-1)![0].scope).toBe('mine'));
    expect(await screen.findByText(/Ajoutez une œuvre à Ma liste pour retrouver ses sorties ici\./)).toBeInTheDocument();
  });

  it('shows a notice when the window was cut', async () => {
    vi.mocked(api.getReleases).mockResolvedValue({ items: [item()], truncated: true, contests: [] });
    render(<CalendrierClient />);
    expect(await screen.findByText(/la liste est incomplète/)).toBeInTheDocument();
  });

  it('week view: seven day cards, releases as rows inside their own day card, today marked', async () => {
    vi.mocked(api.getReleases).mockResolvedValue({
      items: [item({ chapterId: 'c2', workId: 'w2', workSlug: 'onibi', workTitle: 'Onibi', premium: true, releaseAt: at(0) })],
      truncated: false, contests: [],
    });
    render(<CalendrierClient />);
    await screen.findByRole('link', { name: /Onibi/ });
    const cards = screen.getAllByRole('heading', { level: 3 }).map((h) => h.closest('section') as HTMLElement);
    expect(cards).toHaveLength(7);
    const today = cards.filter((c) => within(c).queryByText("Aujourd'hui"));
    expect(today).toHaveLength(1);
    const card = cards.find((c) => within(c).queryByText('Onibi'))!;
    expect(card).toBe(today[0]);
    expect(within(card).getAllByRole('listitem')).toHaveLength(1);
    expect(within(card).getByText('Premium')).toBeInTheDocument();
    expect(within(card).getByText(/^Chapitre 13/)).toBeInTheDocument();
    expect(card.querySelector('.ep-cal-cover')).not.toBeNull();
    expect(readFileSync(resolve(__dirname, '../components/calendrier/calendrier.css'), 'utf8')).not.toMatch(/\.ep-cal-week \.ep-cal-cover \{ display: none/);
    expect(within(card).queryByRole('button')).not.toBeInTheDocument();
    expect(card.closest('.ep-cal-week')).not.toBeNull();
    expect(cards.filter((c) => within(c).queryByText('Aucune sortie'))).toHaveLength(6);
  });

  it('rows show title, faded chapter and the Premium badge only (no time, no Sorti)', async () => {
    vi.mocked(api.getReleases).mockResolvedValue({ items: [item({ premium: true, status: 'published', releaseAt: at(0) })], truncated: false, contests: [] });
    render(<CalendrierClient />);
    await screen.findByRole('link', { name: /Lames de Brume/ });
    expect(screen.getByText('Premium')).toBeVisible();
    expect(screen.queryByText('Sorti')).not.toBeInTheDocument(); // the aria-label still says it
    expect(screen.queryByText(/^\d\d:\d\d$/)).not.toBeInTheDocument();
    const css = readFileSync(resolve(__dirname, '../components/calendrier/calendrier.css'), 'utf8');
    expect(css).toMatch(/min-width: 1024px\) \{[^@]*\.ep-cal-week \{ grid-template-columns: repeat\(7, minmax\(0, 1fr\)\)/);
    // Touch: the contest bands and the « Concours » lines reach 44px like the release rows.
    expect(css).toMatch(/@media \(pointer: coarse\) \{ \.ep-cal-link, \.ep-cal-cline \{ min-height: 44px; \} \.ep-cal-band \{ height: 44px; \} \}/);
  });

  it('month view: a count per day on the grid, choosing a day lists its releases as rows under it', async () => {
    vi.mocked(api.getReleases).mockResolvedValue({ items: [item({ releaseAt: at(0) })], truncated: false, contests: [] }); // today is always in the grid
    const user = userEvent.setup();
    render(<CalendrierClient />);
    await screen.findByRole('link', { name: /Lames de Brume/ });
    await user.click(screen.getByRole('button', { name: 'Mois' }));
    await user.click(await screen.findByRole('button', { name: /, 1 sortie/ }));
    const region = screen.getByRole('region', { name: 'Sorties du jour choisi' });
    expect(within(region).getByRole('heading', { level: 3 })).toBeInTheDocument();
    expect(within(region).getAllByRole('listitem')).toHaveLength(1);
    expect(within(region).getByRole('link', { name: /Lames de Brume/ })).toBeInTheDocument();
    expect(within(region).queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('CalendrierClient contest bands (DR-15)', () => {
  const day = (offset: number, h = 9) => { const d = new Date(); d.setHours(h, 0, 0, 0); d.setDate(d.getDate() + offset); return d.toISOString(); };
  const mondayOffset = -((new Date().getDay() + 6) % 7);
  const contest = (id: string, title: string, a: number, b: number) => ({ id, title, startAt: day(mondayOffset + a), endsAt: day(mondayOffset + b, 23) });
  beforeEach(() => {
    vi.clearAllMocks();
    session.account = null;
    session.loading = false;
  });

  it('a contest is a band over its columns, links to the contest, stacks with an overlapping one, with legend and narrow lines', async () => {
    vi.mocked(api.getReleases).mockResolvedValue({ items: [], truncated: false, contests: [contest('k1', 'Encrage', 1, 3), contest('k2', 'Pluie', 2, 9)] });
    render(<CalendrierClient />);
    const bands = await screen.findAllByTestId('cal-band');
    expect(bands).toHaveLength(2);
    expect(bands[0]).toHaveAttribute('data-col', '2');
    expect(bands[0]).toHaveAttribute('data-span', '3');
    expect(bands[0]).toHaveAttribute('data-lane', '0');
    expect(bands[0]).toHaveAttribute('href', '/concours/k1');
    expect(bands[1]).toHaveAttribute('data-col', '3');
    expect(bands[1]).toHaveAttribute('data-span', '5');
    expect(bands[1]).toHaveAttribute('data-lane', '1');
    expect(screen.getByText('Concours', { selector: '.ep-cal-legend span' })).toBeInTheDocument();
    expect(screen.getByText('Sorties', { selector: '.ep-cal-legend span' })).toBeInTheDocument();
    const lines = screen.getAllByTestId('cal-cline');
    expect(lines.length).toBe(3 + 5);
    expect(lines[0]).toHaveTextContent(/Concours : Encrage, jusqu'au \d+ \w+/);
  });

  it('« Mes séries »: a contest never hides the Ma liste empty state; bands stay', async () => {
    session.account = { id: 'me' };
    vi.mocked(api.getReleases).mockResolvedValue({ items: [], truncated: false, contests: [contest('k1', 'Encrage', 1, 3)] });
    const user = userEvent.setup();
    render(<CalendrierClient />);
    await screen.findAllByTestId('cal-band');
    expect(screen.queryByText(/Ajoutez une œuvre à Ma liste/)).not.toBeInTheDocument(); // « Toutes »: calendar only
    await user.click(screen.getByRole('button', { name: 'Mes séries' }));
    expect(await screen.findByText(/Ajoutez une œuvre à Ma liste pour retrouver ses sorties ici\./)).toBeInTheDocument();
    expect(screen.getAllByTestId('cal-band').length).toBeGreaterThan(0);
  });

  it('a contest running past the week continues on the next week row of the month view', async () => {
    vi.mocked(api.getReleases).mockResolvedValue({ items: [], truncated: false, contests: [contest('k1', 'Long', 0, 40)] });
    const user = userEvent.setup();
    render(<CalendrierClient />);
    await screen.findAllByTestId('cal-band');
    await user.click(screen.getByRole('button', { name: 'Mois' }));
    await waitFor(() => expect(screen.getAllByTestId('cal-band').length).toBeGreaterThan(1));
    const bands = screen.getAllByTestId('cal-band');
    expect(bands[1]).toHaveAttribute('data-col', '1');
    // The continuation is marked by the shared chevron icon, never the « ↳ » glyph (CLAUDE.md glyph rule).
    expect(bands[1].querySelector('.ep-cal-cont')).not.toBeNull();
    expect(bands[1]).not.toHaveTextContent('↳');
    expect(bands[0].querySelector('.ep-cal-cont')).toBeNull();
  });
});
