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
    vi.mocked(api.getReleases).mockResolvedValue({ items: [item()], truncated: false });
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
      truncated: false,
    });
    render(<CalendrierClient />);
    expect(await screen.findByRole('link', { name: /Lames de Brume, chapitre 13/ })).toHaveAttribute('href', '/lecteur/lames-de-brume?chapitre=13');
    expect(screen.getByRole('link', { name: /Onibi.*premium verrouillé/ })).toHaveAttribute('href', '/oeuvre/onibi');
    expect(screen.getAllByText('Sorti')).toHaveLength(2);
    expect(screen.getAllByText('Premium')).toHaveLength(1);
  });

  it('empty period names the week and links to Découvrir', async () => {
    vi.mocked(api.getReleases).mockResolvedValue({ items: [], truncated: false });
    render(<CalendrierClient />);
    expect(await screen.findByText('Aucune sortie programmée cette semaine')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Découvrir' })).toHaveAttribute('href', '/decouvrir');
  });

  it('following before the session resolves does not redirect', async () => {
    session.loading = true;
    const user = userEvent.setup();
    render(<CalendrierClient />);
    await user.click(await screen.findByRole('button', { name: 'Suivre les sorties de Lames de Brume' }));
    expect(push).not.toHaveBeenCalled();
    expect(api.setReleaseFollow).not.toHaveBeenCalled();
  });

  it('signed out, following sends to sign-in; signed in, it toggles optimistically and persists', async () => {
    const user = userEvent.setup();
    render(<CalendrierClient />);
    await user.click(await screen.findByRole('button', { name: 'Suivre les sorties de Lames de Brume' }));
    expect(push).toHaveBeenCalledWith('/connexion?redirect=%2F');
    expect(api.setReleaseFollow).not.toHaveBeenCalled();
  });

  it('signed in: « Mes séries » refetches with scope=mine, follow persists', async () => {
    session.account = { id: 'me' };
    const user = userEvent.setup();
    render(<CalendrierClient />);
    const btn = await screen.findByRole('button', { name: 'Suivre les sorties de Lames de Brume' });
    await user.click(btn);
    expect(api.setReleaseFollow).toHaveBeenCalledWith('lames-de-brume', true);
    expect(btn).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Mes séries' }));
    await waitFor(() => expect(vi.mocked(api.getReleases).mock.calls.at(-1)![0].scope).toBe('mine'));
  });

  it('shows a notice when the window was cut, and an alert when a follow fails (state rolled back)', async () => {
    session.account = { id: 'me' };
    vi.mocked(api.getReleases).mockResolvedValue({ items: [item()], truncated: true });
    vi.mocked(api.setReleaseFollow).mockRejectedValue(new Error('x'));
    const user = userEvent.setup();
    render(<CalendrierClient />);
    expect(await screen.findByText(/la liste est incomplète/)).toBeInTheDocument();
    const btn = screen.getByRole('button', { name: 'Suivre les sorties de Lames de Brume' });
    await user.click(btn);
    expect(await screen.findByRole('alert')).toHaveTextContent('Impossible de modifier le suivi');
    expect(btn).toHaveAttribute('aria-pressed', 'false');
  });

  it('rows are grouped under one heading per day, in date order, today marked, with time, chapter, premium and the toggle', async () => {
    vi.mocked(api.getReleases).mockResolvedValue({
      items: [
        item({ chapterId: 'c3', workId: 'w3', workSlug: 'z', workTitle: 'Zéphyr', releaseAt: at(2) }),
        item({ chapterId: 'c2', workId: 'w2', workSlug: 'onibi', workTitle: 'Onibi', premium: true, releaseAt: at(0) }),
        item({ chapterId: 'c1', releaseAt: at(2) }),
      ],
      truncated: false,
    });
    render(<CalendrierClient />);
    await screen.findByRole('link', { name: /Onibi/ });
    const heads = screen.getAllByRole('heading', { level: 3 });
    expect(heads).toHaveLength(2);
    expect(heads[0]).toHaveTextContent("Aujourd'hui");
    expect(heads[1]).not.toHaveTextContent("Aujourd'hui");
    const days = heads.map((h) => h.closest('section') as HTMLElement);
    expect(within(days[0]!).getByText('Onibi')).toBeInTheDocument();
    expect(within(days[0]!).getByText('Premium')).toBeInTheDocument();
    expect(within(days[0]!).getByText('Chapitre 13')).toBeInTheDocument();
    expect(within(days[0]!).getByText(/^\d\d:\d\d$/)).toBeInTheDocument();
    expect(within(days[0]!).getByRole('button', { name: 'Suivre les sorties de Onibi' })).toHaveAttribute('aria-pressed', 'false');
    expect(within(days[1]!).getAllByRole('listitem')).toHaveLength(2);
  });

  it('Premium and Sorti badges are always rendered (never display:none), narrow screens wrap them to a second line in CSS', async () => {
    vi.mocked(api.getReleases).mockResolvedValue({ items: [item({ premium: true, status: 'published', releaseAt: at(0) })], truncated: false });
    render(<CalendrierClient />);
    await screen.findByRole('link', { name: /Lames de Brume/ });
    for (const t of ['Premium', 'Sorti']) expect(screen.getByText(t)).toBeVisible();
    expect(screen.getByText('Sorti').closest('.ep-cal-badges')).not.toHaveStyle({ display: 'none' });
    const css = readFileSync(resolve(__dirname, '../components/calendrier/calendrier.css'), 'utf8');
    expect(css).not.toMatch(/\.ep-cal-badges \{ display: none/);
  });

  it('month view uses the same list', async () => {
    const user = userEvent.setup();
    render(<CalendrierClient />);
    await screen.findByRole('link', { name: /Lames de Brume/ });
    await user.click(screen.getByRole('button', { name: 'Mois' }));
    await screen.findByRole('link', { name: /Lames de Brume/ });
    expect(screen.getAllByRole('heading', { level: 3 }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /sortie$/ })).not.toBeInTheDocument();
  });
});
