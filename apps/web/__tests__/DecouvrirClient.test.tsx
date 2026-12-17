import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CatalogResponse, TrendingWork, ActiveContest, EditorPickItem } from '@encre-et-plume/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    getCatalog: vi.fn(),
    getCatalogTrending: vi.fn(),
    getActiveContest: vi.fn(),
    getCatalogEditorPick: vi.fn(),
    getProfile: vi.fn(),
  };
});

vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({ push: vi.fn() })),
  useSearchParams: vi.fn(() => new URLSearchParams('')),
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import * as api from '../lib/api';
import { useRouter, useSearchParams } from 'next/navigation';
import type { AccountSummary, ProfileResponse } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';
import DecouvrirClient from '../components/catalog/DecouvrirClient';

const creatorAccount: AccountSummary = {
  id: 'acc-yuki', displayName: 'Yuki', email: 'y@x.fr', role: 'utilisateur', verified: false, slug: 'yuki-moreau',
  avatar: null, createdAt: '2026-01-01T00:00:00.000Z', preferences: { theme: 'system', dmPolicy: 'requests' }, emailVerified: true,
  needsCguReconsent: false, onboarded: true, isAdult: true,
};

function renderWithSession(account: AccountSummary | null) {
  return render(
    <SessionContext.Provider value={{ account, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
      <DecouvrirClient />
    </SessionContext.Provider>,
  );
}

const catalogPage1: CatalogResponse = {
  items: [
    { id: '1', slug: 'lames-de-brume', title: 'Lames de Brume', genre: 'Seinen', chapterCount: 12, likeCount: 3400, complete: true, format: 'Manga', cover: null, is18plus: false },
  ],
  total: 47,
  page: 1,
  pageSize: 12,
  totalPages: 4,
};

const trending: TrendingWork[] = [
  { id: '1', slug: 'neon-sutra', rank: 1, title: 'Néon Sutra', cover: null, genre: 'Shōnen', likeCount: 8100, growthPct: 24, is18plus: false },
];
const contest: ActiveContest = {
  id: 'c1',
  category: 'CONCOURS',
  title: 'Prix du jeune mangaka 2026',
  subtitle: 'Doté par un éditeur · clôture 30 j',
  ctaLabel: 'Participer',
  href: '/concours',
};
const editorPicks: EditorPickItem[] = [{ id: 'p1', workId: 'w-eb', workSlug: 'encre-blanche', title: 'Encre Blanche', cover: null, genre: 'Josei', is18plus: false, pickedBy: 'Maison Tsubaki' }];

function mockApi(catalog: CatalogResponse) {
  vi.mocked(api.getCatalog).mockResolvedValue(catalog);
  vi.mocked(api.getCatalogTrending).mockResolvedValue(trending);
  vi.mocked(api.getActiveContest).mockResolvedValue(contest);
  vi.mocked(api.getCatalogEditorPick).mockResolvedValue(editorPicks);
}

describe('DecouvrirClient (DR-2 FE-8)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams('') as unknown as ReturnType<typeof useSearchParams>);
    vi.mocked(useRouter).mockReturnValue({ push: vi.fn() } as unknown as ReturnType<typeof useRouter>);
    mockApi(catalogPage1);
  });

  it('fetches the catalog with the URL filters and announces the result count (F12, F18)', async () => {
    vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams('genre=seinen') as unknown as ReturnType<typeof useSearchParams>);
    render(<DecouvrirClient />);
    await waitFor(() => expect(api.getCatalog).toHaveBeenCalled());
    const query = vi.mocked(api.getCatalog).mock.calls[0]![0];
    expect(query.getAll('genre')).toEqual(['seinen']);

    await waitFor(() => expect(screen.getByText('47 œuvres')).toBeInTheDocument());
    expect(screen.getByText('47 œuvres').closest('[aria-live]')).toHaveAttribute('aria-live', 'polite');
  });

  it('the « Trier » menu lists the three sorts and navigates with the picked one', async () => {
    const push = vi.fn();
    vi.mocked(useRouter).mockReturnValue({ push } as unknown as ReturnType<typeof useRouter>);
    const user = userEvent.setup();
    render(<DecouvrirClient />);
    const trigger = screen.getByRole('button', { name: /trier : populaires/i });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await user.click(trigger);
    const items = screen.getAllByRole('menuitemradio');
    expect(items.map((i) => i.textContent)).toEqual(['Populaires', 'Nouveautés', 'Mieux notées']);
    expect(screen.getByRole('menuitemradio', { name: 'Populaires' })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('menuitemradio', { name: 'Nouveautés' }));
    expect(push).toHaveBeenCalledWith(expect.stringContaining('tri=nouveautes'));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('the trigger names the current sort from the URL', () => {
    vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams('tri=mieux-notees') as unknown as ReturnType<typeof useSearchParams>);
    render(<DecouvrirClient />);
    expect(screen.getByRole('button', { name: /trier : mieux notées/i })).toBeInTheDocument();
  });

  it('the Grille / Liste toggle switches the results layout (presentation only, no navigation)', async () => {
    const push = vi.fn();
    vi.mocked(useRouter).mockReturnValue({ push } as unknown as ReturnType<typeof useRouter>);
    const user = userEvent.setup();
    const { container } = render(<DecouvrirClient />);
    await waitFor(() => expect(screen.getByText('Lames de Brume')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Grille' })).toHaveAttribute('aria-pressed', 'true');
    expect(container.querySelector('.ep-decouvrir-grid')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: 'Liste' }));
    expect(screen.getByRole('button', { name: 'Liste' })).toHaveAttribute('aria-pressed', 'true');
    expect(container.querySelector('.ep-decouvrir-grid')).toBeNull();
    expect(screen.getByText('Lames de Brume')).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  it('changing a filter from the sidebar auto-applies and navigates with the new query (F17, round 2)', async () => {
    const push = vi.fn();
    vi.mocked(useRouter).mockReturnValue({ push } as unknown as ReturnType<typeof useRouter>);
    const user = userEvent.setup();
    render(<DecouvrirClient />);
    await waitFor(() => expect(screen.getByText('Lames de Brume')).toBeInTheDocument());

    await user.click(screen.getByRole('checkbox', { name: 'Manga' }));

    expect(push).toHaveBeenCalledWith(expect.stringContaining('/decouvrir?'));
    expect(push).toHaveBeenCalledWith(expect.stringContaining('format=Manga'));
  });

  it('re-fetches when the URL search params change (back/forward navigation)', async () => {
    vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams('') as unknown as ReturnType<typeof useSearchParams>);
    const { rerender } = render(<DecouvrirClient />);
    await waitFor(() => expect(api.getCatalog).toHaveBeenCalledTimes(1));

    vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams('genre=josei') as unknown as ReturnType<typeof useSearchParams>);
    rerender(<DecouvrirClient />);
    await waitFor(() => expect(api.getCatalog).toHaveBeenCalledTimes(2));
    const query = vi.mocked(api.getCatalog).mock.calls[1]![0];
    expect(query.getAll('genre')).toEqual(['josei']);
  });

  it('mounts the right rail sections (F15)', async () => {
    render(<DecouvrirClient />);
    await waitFor(() => expect(screen.getByText('Actualités')).toBeInTheDocument());
    expect(screen.getByText('Prix du jeune mangaka 2026')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /néon sutra en vogue cette semaine/i })).toBeInTheDocument();
    expect(screen.getByText('SÉLECTION ÉDITEUR')).toBeInTheDocument();
  });

  // DR-14: the red block is now the TERMINAL path only. A 4xx that retrying cannot fix still shows it,
  // with its « Réessayer » button intact.
  it('shows an error state with a working retry when the catalog fetch fails terminally', async () => {
    vi.mocked(api.getCatalog).mockRejectedValueOnce({ statusCode: 404, message: 'Introuvable', error: 'NOT_FOUND' });
    const user = userEvent.setup();
    render(<DecouvrirClient />);
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());

    vi.mocked(api.getCatalog).mockResolvedValueOnce(catalogPage1);
    await user.click(screen.getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(screen.getByText('Lames de Brume')).toBeInTheDocument());
  });

  // DR-14 F1 — a transient failure keeps the skeleton and retries silently; no red block, ever.
  it('keeps the skeleton and retries on a transient failure, never showing the red block', async () => {
    vi.mocked(api.getCatalog).mockRejectedValueOnce({ statusCode: 503, message: 'Indisponible', error: 'UNAVAILABLE' });
    render(<DecouvrirClient />);
    await waitFor(() => expect(api.getCatalog).toHaveBeenCalledTimes(1));

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Chargement du catalogue…')).toBeInTheDocument();

    vi.mocked(api.getCatalog).mockResolvedValue(catalogPage1);
    await waitFor(() => expect(screen.getByText('Lames de Brume')).toBeInTheDocument());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('auto-loads the next page when the infinite-scroll sentinel intersects (button stays as fallback)', async () => {
    // Controllable IntersectionObserver so the test can simulate the sentinel scrolling into view.
    let io: { cb: IntersectionObserverCallback; el?: Element } | null = null;
    class MockIO {
      cb: IntersectionObserverCallback;
      el?: Element;
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb;
        io = this;
      }
      observe(el: Element) {
        this.el = el;
      }
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    }
    vi.stubGlobal('IntersectionObserver', MockIO);

    render(<DecouvrirClient />);
    await waitFor(() => expect(screen.getByText('Lames de Brume')).toBeInTheDocument());
    // The fallback button is still present for no-JS / keyboard users.
    expect(screen.getByRole('button', { name: 'Afficher plus de résultats' })).toBeInTheDocument();

    const nextPage: CatalogResponse = {
      items: [{ id: '2', slug: 'onibi', title: 'Onibi', genre: 'Fantastique', chapterCount: 14, likeCount: 1900, complete: false, format: 'Manga', cover: null, is18plus: false }],
      total: 47,
      page: 2,
      pageSize: 12,
      totalPages: 4,
    };
    vi.mocked(api.getCatalog).mockResolvedValueOnce(nextPage);

    // Simulate the sentinel scrolling into view — no button click.
    io!.cb([{ isIntersecting: true } as IntersectionObserverEntry], io as unknown as IntersectionObserver);
    await waitFor(() => expect(screen.getByText('Onibi')).toBeInTheDocument());
    expect(screen.getByText('Lames de Brume')).toBeInTheDocument();

    vi.unstubAllGlobals();
  });

  it('renders "Afficher plus de résultats" when more pages remain and appends the next page', async () => {
    const user = userEvent.setup();
    render(<DecouvrirClient />);
    await waitFor(() => expect(screen.getByText('Lames de Brume')).toBeInTheDocument());
    const nextPage: CatalogResponse = {
      items: [{ id: '2', slug: 'onibi', title: 'Onibi', genre: 'Fantastique', chapterCount: 14, likeCount: 1900, complete: false, format: 'Manga', cover: null, is18plus: false }],
      total: 47,
      page: 2,
      pageSize: 12,
      totalPages: 4,
    };
    vi.mocked(api.getCatalog).mockResolvedValueOnce(nextPage);
    await user.click(screen.getByRole('button', { name: 'Afficher plus de résultats' }));
    await waitFor(() => expect(screen.getByText('Onibi')).toBeInTheDocument());
    expect(screen.getByText('Lames de Brume')).toBeInTheDocument();
  });
});

// DR-12 iter3 (FE-12 · V11) — "＋ Poster une œuvre" on the Catalogue heading row, creators only,
// opening the "Nouveau projet" fork.
describe('DecouvrirClient — "＋ Poster une œuvre" (DR-12 FE-12)', () => {
  const creatorProfile = { creatorRoles: ['dessinateur'] } as unknown as ProfileResponse;
  const readerProfile = { creatorRoles: [] } as unknown as ProfileResponse;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams('') as unknown as ReturnType<typeof useSearchParams>);
    vi.mocked(useRouter).mockReturnValue({ push: vi.fn() } as unknown as ReturnType<typeof useRouter>);
    mockApi(catalogPage1);
  });

  it('does NOT render the button for an anonymous visitor', async () => {
    renderWithSession(null);
    await waitFor(() => expect(screen.getByText('47 œuvres')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: '＋ Poster une œuvre' })).not.toBeInTheDocument();
  });

  it('does NOT render the button for a non-creator account', async () => {
    vi.mocked(api.getProfile).mockResolvedValue(readerProfile);
    renderWithSession(creatorAccount);
    await waitFor(() => expect(screen.getByText('47 œuvres')).toBeInTheDocument());
    await waitFor(() => expect(api.getProfile).toHaveBeenCalledWith('yuki-moreau'));
    expect(screen.queryByRole('button', { name: '＋ Poster une œuvre' })).not.toBeInTheDocument();
  });

  it('renders the button for a creator and navigates to the /creer wizard (CS-1)', async () => {
    vi.mocked(api.getProfile).mockResolvedValue(creatorProfile);
    const push = vi.fn();
    vi.mocked(useRouter).mockReturnValue({ push } as unknown as ReturnType<typeof useRouter>);
    const user = userEvent.setup();
    renderWithSession(creatorAccount);

    await user.click(await screen.findByRole('button', { name: '＋ Poster une œuvre' }));
    expect(push).toHaveBeenCalledWith('/creer');
  });
});

// Task 24: « Repérées » (`reperees=1`), a publisher's own « À repérer » picks. Verified publishers and admins only.
describe('DecouvrirClient « Repérées » filter (Task 24)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams('') as unknown as ReturnType<typeof useSearchParams>);
    vi.mocked(useRouter).mockReturnValue({ push: vi.fn() } as unknown as ReturnType<typeof useRouter>);
    mockApi(catalogPage1);
  });

  const publisher = { ...creatorAccount, role: 'editor', verified: true } as AccountSummary;
  const admin = { ...creatorAccount, role: 'admin' } as AccountSummary;
  const lastQuery = () => vi.mocked(api.getCatalog).mock.calls.at(-1)![0];

  it('a publisher and an admin get the checkbox; ticking it navigates with reperees=1', async () => {
    const push = vi.fn();
    vi.mocked(useRouter).mockReturnValue({ push } as unknown as ReturnType<typeof useRouter>);
    vi.mocked(api.getProfile).mockResolvedValue({ creatorRoles: [] } as unknown as ProfileResponse);
    const user = userEvent.setup();
    const { unmount } = renderWithSession(admin);
    expect(screen.getByRole('group', { name: 'Édition' })).toBeInTheDocument();
    unmount();
    renderWithSession(publisher);
    await user.click(screen.getByRole('checkbox', { name: 'Repérées' }));
    expect(push).toHaveBeenCalledWith('/decouvrir?reperees=1');
  });

  it('a member or a visitor never sees it', () => {
    vi.mocked(api.getProfile).mockResolvedValue({ creatorRoles: [] } as unknown as ProfileResponse);
    const { unmount } = renderWithSession(creatorAccount);
    expect(screen.queryByRole('checkbox', { name: 'Repérées' })).toBeNull();
    unmount();
    renderWithSession(null);
    expect(screen.queryByRole('checkbox', { name: 'Repérées' })).toBeNull();
  });

  it('from the URL: a publisher gets the active chip and the filtered fetch', async () => {
    vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams('reperees=1') as unknown as ReturnType<typeof useSearchParams>);
    vi.mocked(api.getProfile).mockResolvedValue({ creatorRoles: [] } as unknown as ProfileResponse);
    renderWithSession(publisher);
    expect(screen.getByRole('button', { name: 'Retirer le filtre Repérées' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Repérées' })).toBeChecked();
    await waitFor(() => expect(lastQuery().get('reperees')).toBe('1'));
  });

  it('from the URL: a member gets neither the chip nor the filter (the server ignores it anyway)', async () => {
    vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams('reperees=1') as unknown as ReturnType<typeof useSearchParams>);
    vi.mocked(api.getProfile).mockResolvedValue({ creatorRoles: [] } as unknown as ProfileResponse);
    renderWithSession(creatorAccount);
    await waitFor(() => expect(api.getCatalog).toHaveBeenCalled());
    expect(lastQuery().get('reperees')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retirer le filtre Repérées' })).toBeNull();
  });
});
