import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import type {
  FeaturedWork,
  TrendingWork,
  TopCreatorsResponse,
  ScheduledRelease,
  CatalogResponse,
  GalleryListResponse,
  ReadingHistoryResponse,
  CallsBoardResponse,
  CallCard,
} from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

vi.mock('../lib/api', () => ({
  getFeatured: vi.fn(),
  getReadingHistory: vi.fn(),
  getScheduledReleases: vi.fn(),
  getCatalog: vi.fn(),
  getRankingByCategory: vi.fn(),
  getTopCreators: vi.fn(),
  getTrending: vi.fn(),
  getGallery: vi.fn(),
  getCallsBoard: vi.fn(),
  // HeroCarousel's per-slide detail + DR-9 save toggle (unused by this suite's assertions).
  getWork: vi.fn(() => new Promise(() => {})),
  getWorkChapters: vi.fn(),
  getReactionState: vi.fn().mockResolvedValue({}),
  likeReaction: vi.fn(),
  unlikeReaction: vi.fn(),
  saveReaction: vi.fn(),
  unsaveReaction: vi.fn(),
}));

import * as api from '../lib/api';
import AccueilClient from '../components/AccueilClient';

// <Parts> lines render each part in its own span: match the whole line by its text content.
const partsText = (text: string | RegExp) => (_: string, el: Element | null) =>
  !!el?.classList.contains('ep-parts') && (typeof text === 'string' ? el.textContent === text : text.test(el.textContent ?? ''));

const featured: FeaturedWork[] = [{ id: '1', slug: 'neon-sutra', title: 'Néon Sutra', cover: null, meta: 'meta', genre: 'Shōnen', is18plus: false }];
const trending: TrendingWork[] = [{ id: '1', slug: 'neon-sutra', rank: 1, title: 'Néon Sutra', cover: null, genre: 'Shōnen', likeCount: 8100, growthPct: 24, is18plus: false }];
const topCreators: TopCreatorsResponse = {
  artist: { id: 'a1', name: 'Yuki Moreau', slug: 'dr1-yuki-moreau', avatar: null, role: 'dessinateur' },
  scenarist: null,
};
const scheduled: ScheduledRelease[] = [
  { id: 'c1', workId: 'w1', workSlug: 'lames-de-brume', workTitle: 'Lames de Brume', chapterNumber: 2, genre: 'Seinen', releaseAt: new Date(Date.now() + 86_400_000).toISOString() },
];
const catalog = {
  items: [{ id: 'w9', slug: 'vertige', title: 'Vertige', genre: 'Seinen', chapterCount: 12, likeCount: 3400, complete: false, format: 'Manga', cover: null, is18plus: false }],
  total: 1, page: 1, pageSize: 12, totalPages: 1,
} as CatalogResponse;
const gallery = {
  items: [{ id: 'i1', title: 'Pluie de Néons', artistName: 'Yuki Moreau', artistSlug: null, category: 'couvertures', categoryLabel: 'Couvertures', likeCount: 1, thumbnail: null, is18plus: false }],
  total: 1, page: 1, pageSize: 12, totalPages: 1, summary: { illustrationCount: 1, artistCount: 1 },
} as GalleryListResponse;
const history: ReadingHistoryResponse = {
  items: [{ workSlug: 'lames-de-brume', workTitle: 'Lames de Brume', chapterNumber: 1, chapterTitle: null, page: 3, totalPages: 6, updatedAt: '2026-12-01T00:00:00.000Z' }],
  total: 1, page: 1, pageSize: 20, totalPages: 1,
};
const call = {
  id: 'k1', title: 'One-shot fantastique', tags: ['Fantastique'], authorName: 'Théo M.', closesInDays: 2, authorAvatar: null,
  seekingRoles: ['dessinateur'],
} as unknown as CallCard;

function renderClient(account: { id: string } | null = null) {
  return render(
    <SessionContext.Provider value={{ account: account as never, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
      <AccueilClient />
    </SessionContext.Provider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getFeatured).mockResolvedValue(featured);
  vi.mocked(api.getReadingHistory).mockResolvedValue(history);
  vi.mocked(api.getScheduledReleases).mockResolvedValue(scheduled);
  vi.mocked(api.getCatalog).mockResolvedValue(catalog);
  vi.mocked(api.getRankingByCategory).mockResolvedValue([]);
  vi.mocked(api.getTopCreators).mockResolvedValue(topCreators);
  vi.mocked(api.getTrending).mockResolvedValue(trending);
  vi.mocked(api.getGallery).mockResolvedValue(gallery);
  vi.mocked(api.getCallsBoard).mockImplementation(async (q) =>
    ({ items: [call], total: q?.role === 'dessinateur' ? 24 : 1, page: 1, pageSize: 10 }) as CallsBoardResponse,
  );
});

describe('AccueilClient — visitor', () => {
  it('renders every public section once all feeds resolve', async () => {
    renderClient();
    expect(await screen.findByTestId('hero-slide-title')).toHaveTextContent('Néon Sutra');
    expect(await screen.findByRole('heading', { name: 'Sorties de la semaine' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Œuvres populaires' })).toBeInTheDocument();
    // The like count is a heart pictogram + the number; the words stay for screen readers only.
    const likes = screen.getByLabelText("3 400 j'aime");
    expect(likes).toHaveTextContent(/^3 400$/);
    expect(likes.querySelector('svg')).not.toBeNull();
    expect(screen.queryByText(/j'aime/)).toBeNull();
    expect(screen.getByRole('heading', { name: 'Classement' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Galerie du jour' })).toBeInTheDocument();
    expect(screen.getByText(partsText('« Pluie de Néons » Yuki Moreau'))).toBeInTheDocument();
    // No créateurs ranking yet → the home's top creators fill « Artistes populaires ».
    expect(await screen.findByRole('heading', { name: 'Artistes populaires' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Yuki Moreau' })).toHaveAttribute('href', '/dr1-yuki-moreau');
  });

  it('never asks for the signed-in feeds and shows the band without calls', async () => {
    renderClient();
    expect(await screen.findByText('Une histoire à raconter,', { exact: false })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Voir les annonces' })).toHaveAttribute('href', '/appels');
    expect(api.getReadingHistory).not.toHaveBeenCalled();
    expect(api.getCallsBoard).not.toHaveBeenCalled();
    expect(screen.queryByRole('heading', { name: 'Reprendre la lecture' })).not.toBeInTheDocument();
  });

  it('hides « Sorties de la semaine » when nothing is scheduled', async () => {
    vi.mocked(api.getScheduledReleases).mockResolvedValue([]);
    renderClient();
    await screen.findByRole('heading', { name: 'Œuvres populaires' });
    expect(screen.queryByRole('heading', { name: 'Sorties de la semaine' })).not.toBeInTheDocument();
  });

  it('shows a skeleton while pending', async () => {
    vi.mocked(api.getFeatured).mockReturnValue(new Promise(() => {}));
    renderClient();
    expect(screen.getAllByRole('status').length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Œuvres populaires' })).toBeInTheDocument());
  });
});

describe('AccueilClient — signed in', () => {
  it('shows « Reprendre la lecture » with « Tout voir » → /reprendre, and the band with its open calls', async () => {
    renderClient({ id: 'u1' });
    expect(await screen.findByRole('heading', { name: 'Reprendre la lecture' })).toBeInTheDocument();
    expect(screen.getByText('1 série en cours')).toBeInTheDocument();
    const resume = screen.getAllByRole('link', { name: /Lames de Brume/ }).map((a) => a.getAttribute('href'));
    expect(resume).toContain('/lecteur/lames-de-brume?chapitre=1&page=3');
    const toutVoir = screen.getAllByRole('link', { name: 'Tout voir' }).find((a) => a.getAttribute('href') === '/reprendre');
    expect(toutVoir).toBeDefined();
    expect(await screen.findByText(/Il manque le dessinà 24 scénarios/)).toBeInTheDocument();
    expect(screen.getByText(partsText('Cherche dessin One-shot fantastique'))).toBeInTheDocument();
    expect(screen.getByText('urgent')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: "Répondre à l'annonce « One-shot fantastique »" })).toHaveAttribute('href', '/appels?call=k1');
  });
});

describe('AccueilClient — one feed fails independently', () => {
  // DR-14: only a TERMINAL failure still swaps a section for its red block.
  it('shows an error for the terminally failed section but still renders the others', async () => {
    vi.mocked(api.getTrending).mockRejectedValue({ statusCode: 404, message: 'Introuvable', error: 'NOT_FOUND' });
    renderClient();

    await screen.findByTestId('hero-slide-title');
    expect(await screen.findByText(/section indisponible/i)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Sorties de la semaine' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Galerie du jour' })).toBeInTheDocument();
  });

  // DR-14 F1/F13: a transient failure keeps that section's skeleton and retries; no red block.
  it('keeps the skeleton of a transiently failed section and recovers on the retry', async () => {
    vi.mocked(api.getTrending)
      .mockRejectedValueOnce({ statusCode: 500, message: 'Erreur', error: 'INTERNAL' })
      .mockResolvedValue(trending);
    renderClient();

    await screen.findByTestId('hero-slide-title');
    expect(screen.queryByText(/section indisponible/i)).not.toBeInTheDocument();
    await waitFor(() => expect(api.getTrending).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/section indisponible/i)).not.toBeInTheDocument();
  });
});
