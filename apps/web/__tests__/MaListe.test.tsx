import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ListItemDto, LikedWorkDto, LikedIllustrationDto, AccountSummary } from '@encre-et-plume/shared';
import { WORK_FORMAT_ILLUSTRATIONS } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    getMyList: vi.fn(),
    getMyLikes: vi.fn(),
    unsaveReaction: vi.fn(),
    unlikeReaction: vi.fn(),
    getSavedIllustrations: vi.fn().mockResolvedValue([]),
    getLikedIllustrations: vi.fn().mockResolvedValue([]),
    getReadingHistory: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20, totalPages: 0 }),
  };
});

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import * as api from '../lib/api';
import MaListeClient from '../components/maliste/MaListeClient';

// <Parts> lines render each part in its own span: match the whole line by its text content.
const partsText = (text: string | RegExp) => (_: string, el: Element | null) =>
  !!el?.classList.contains('ep-parts') && (typeof text === 'string' ? el.textContent === text : text.test(el.textContent ?? ''));

const account: AccountSummary = {
  id: 'u1',
  displayName: 'Camille R.',
  email: 'camille@example.com',
  role: 'utilisateur',
  verified: false,
  slug: 'camille-roux',
  avatar: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  preferences: { theme: 'system', dmPolicy: 'requests' },
  emailVerified: true,
  needsCguReconsent: false,
  onboarded: true,
  isAdult: true,
};

const listItems: ListItemDto[] = [
  {
    slug: 'lames-de-brume',
    title: 'Lames de Brume',
    cover: null,
    format: 'Roman',
    savedAt: '2026-06-01T00:00:00.000Z',
    lastChapterNumber: 5,
    page: 3,
    totalChapters: 12,
    progressPercent: 42,
  },
  {
    slug: 'onibi',
    title: 'Onibi',
    cover: null,
    format: 'Roman',
    savedAt: '2026-06-02T00:00:00.000Z',
    lastChapterNumber: null,
    page: null,
    totalChapters: 14,
    progressPercent: 0,
  },
];

const savedCollection: ListItemDto = {
  slug: 'atelier-encre',
  title: 'Atelier Encre',
  cover: null,
  format: WORK_FORMAT_ILLUSTRATIONS,
  savedAt: '2026-06-03T00:00:00.000Z',
  lastChapterNumber: null,
  page: null,
  totalChapters: 0,
  progressPercent: 0,
};

const likeItems: LikedWorkDto[] = [
  { slug: 'neon-sutra', title: 'Néon Sutra', cover: null, format: 'Roman', genre: 'Shōnen', likeCount: 8100, likedAt: '2026-06-01T00:00:00.000Z' },
];

const likedCollection: LikedWorkDto = {
  slug: 'galerie-fauve',
  title: 'Galerie Fauve',
  cover: null,
  format: WORK_FORMAT_ILLUSTRATIONS,
  genre: 'Illustration',
  likeCount: 210,
  likedAt: '2026-06-04T00:00:00.000Z',
};

const savedIllustrations: LikedIllustrationDto[] = [
  { id: 'i1', title: 'Pluie de Néons', artistName: 'Yuki Moreau', category: 'process', categoryLabel: 'Process', image: null, likeCount: 3400 },
];

const likedIllustrations: LikedIllustrationDto[] = [
  { id: 'i2', title: 'Étude d’encre', artistName: 'Yuki Moreau', category: 'process', categoryLabel: 'Process', image: null, likeCount: 1300 },
];

function renderClient(acc: AccountSummary | null = account) {
  return render(
    <SessionContext.Provider value={{ account: acc, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
      <MaListeClient />
    </SessionContext.Provider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('MaListeClient (DR-8)', () => {
  it('anonymous visitors see a sign-in prompt and no data is fetched', () => {
    renderClient(null);
    expect(screen.getByRole('link', { name: /se connecter/i })).toHaveAttribute(
      'href',
      '/connexion?redirect=/ma-liste',
    );
    expect(api.getMyList).not.toHaveBeenCalled();
    expect(api.getMyLikes).not.toHaveBeenCalled();
  });

  it('shows a loading skeleton before data resolves', () => {
    vi.mocked(api.getMyList).mockReturnValue(new Promise(() => {}));
    vi.mocked(api.getMyLikes).mockReturnValue(new Promise(() => {}));
    renderClient();
    expect(screen.getAllByRole('status').length).toBeGreaterThan(0);
  });

  it('shows two tabs with data-driven counts once loaded', async () => {
    vi.mocked(api.getMyList).mockResolvedValue(listItems);
    vi.mocked(api.getMyLikes).mockResolvedValue(likeItems);
    renderClient();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Ma liste 2' })).toBeInTheDocument());
    expect(screen.getByRole('tab', { name: 'Coups de cœur 1' })).toBeInTheDocument();
    expect(screen.getByRole('tabpanel')).toBeInTheDocument();
  });

  // Redesign P9b: the card's progress is the « Ch. N sur M » line (no cover bar).
  it('Ma liste card: started shows « Ch. N sur M » and resumes at the saved page, unstarted shows "Non commencé"', async () => {
    vi.mocked(api.getMyList).mockResolvedValue(listItems);
    vi.mocked(api.getMyLikes).mockResolvedValue([]);
    renderClient();
    await waitFor(() => expect(screen.getByText('Lames de Brume')).toBeInTheDocument());

    expect(screen.getByText('Ch. 5 sur 12')).toBeInTheDocument();
    expect(screen.getByText('Non commencé')).toBeInTheDocument();

    const link = screen
      .getAllByRole('link')
      .find((a) => a.getAttribute('href')?.startsWith('/lecteur/lames-de-brume'));
    expect(link).toHaveAttribute('href', '/lecteur/lames-de-brume?chapitre=5&page=3');
  });

  it('remove ✕: hides the card and shows Annuler; undo restores it without calling the API', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(api.getMyList).mockResolvedValue(listItems);
    vi.mocked(api.getMyLikes).mockResolvedValue([]);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderClient();
    await waitFor(() => expect(screen.getByText('Lames de Brume')).toBeInTheDocument());

    await user.click(screen.getAllByRole('button', { name: 'Retirer de ma liste' })[0]);
    expect(screen.queryByText('Lames de Brume')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Annuler' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(screen.getByText('Lames de Brume')).toBeInTheDocument();
    expect(api.unsaveReaction).not.toHaveBeenCalled();
  });

  it('remove ✕: lapsing the undo window calls unsaveReaction (DR-9 FE7 re-point) and decrements the tab count', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(api.getMyList).mockResolvedValue(listItems);
    vi.mocked(api.getMyLikes).mockResolvedValue([]);
    vi.mocked(api.unsaveReaction).mockResolvedValue({ active: false, count: 0 });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderClient();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Ma liste 2' })).toBeInTheDocument());

    await user.click(screen.getAllByRole('button', { name: 'Retirer de ma liste' })[0]);
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    await waitFor(() =>
      expect(api.unsaveReaction).toHaveBeenCalledWith({ targetType: 'work', targetId: 'lames-de-brume' }),
    );
    expect(screen.getByRole('tab', { name: 'Ma liste 1' })).toBeInTheDocument();
  });

  it('Coups de cœur card shows a ♥ badge, genre + like count, and links to the work page', async () => {
    vi.mocked(api.getMyList).mockResolvedValue([]);
    vi.mocked(api.getMyLikes).mockResolvedValue(likeItems);
    const user = userEvent.setup();
    renderClient();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Coups de cœur 1' })).toBeInTheDocument());
    await user.click(screen.getByRole('tab', { name: 'Coups de cœur 1' }));

    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', '/oeuvre/neon-sutra');
    expect(link).toHaveTextContent(/Néon Sutra/);
    expect(link).toHaveTextContent(/Shōnen/);
    expect(link).toHaveTextContent('8,1k');
  });

  it('DR-9 FE7: unliking a Coups de cœur card removes it and calls unlikeReaction', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(api.getMyList).mockResolvedValue([]);
    vi.mocked(api.getMyLikes).mockResolvedValue(likeItems);
    vi.mocked(api.unlikeReaction).mockResolvedValue({ active: false, count: 8099 });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderClient();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Coups de cœur 1' })).toBeInTheDocument());
    await user.click(screen.getByRole('tab', { name: 'Coups de cœur 1' }));
    await waitFor(() => expect(screen.getByText('Néon Sutra')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Retirer le j\'aime' }));
    expect(screen.queryByText('Néon Sutra')).not.toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    await waitFor(() =>
      expect(api.unlikeReaction).toHaveBeenCalledWith({ targetType: 'work', targetId: 'neon-sutra' }),
    );
  });

  it('shows the per-tab empty state', async () => {
    vi.mocked(api.getMyList).mockResolvedValue([]);
    vi.mocked(api.getMyLikes).mockResolvedValue([]);
    renderClient();
    await waitFor(() => expect(screen.getByText('Votre liste est vide')).toBeInTheDocument());
  });

  // ── Issue 3: liked/saved illustrations rendered within their matching tab ──

  it('saved illustrations render under "Ma liste" and count toward its tab count', async () => {
    vi.mocked(api.getMyList).mockResolvedValue([]);
    vi.mocked(api.getMyLikes).mockResolvedValue([]);
    vi.mocked(api.getSavedIllustrations).mockResolvedValue(savedIllustrations);
    vi.mocked(api.getLikedIllustrations).mockResolvedValue([]);
    renderClient();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Ma liste 1' })).toBeInTheDocument());
    const link = screen.getByRole('link', { name: /Pluie de Néons/ });
    expect(link).toHaveAttribute('href', '/illustration/i1');
    expect(screen.queryByText('Votre liste est vide')).not.toBeInTheDocument();
    // Consistency: the saved tab shows reading-progress (not ♥) on works, so illustration cards
    // here carry no ♥ like count either.
    expect(screen.queryByLabelText(/j'aime/)).not.toBeInTheDocument();
  });

  it('liked illustrations render under "Coups de cœur" and count toward its tab count', async () => {
    vi.mocked(api.getMyList).mockResolvedValue([]);
    vi.mocked(api.getMyLikes).mockResolvedValue([]);
    vi.mocked(api.getSavedIllustrations).mockResolvedValue([]);
    vi.mocked(api.getLikedIllustrations).mockResolvedValue(likedIllustrations);
    const user = userEvent.setup();
    renderClient();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Coups de cœur 1' })).toBeInTheDocument());
    await user.click(screen.getByRole('tab', { name: 'Coups de cœur 1' }));
    const link = screen.getByRole('link', { name: /Étude d.encre/ });
    expect(link).toHaveAttribute('href', '/illustration/i2');
    // Consistency with LikeCard: on the Likes tab, illustration cards show the ♥ like count too.
    expect(screen.getByLabelText(/j'aime/)).toBeInTheDocument();
  });

  // ── Coordinator follow-up: illustration remove/unlike, mirroring the work cards ──

  it('saved illustration remove ✕: hides the card and shows Annuler; undo restores it without calling the API', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(api.getMyList).mockResolvedValue([]);
    vi.mocked(api.getMyLikes).mockResolvedValue([]);
    vi.mocked(api.getSavedIllustrations).mockResolvedValue(savedIllustrations);
    vi.mocked(api.getLikedIllustrations).mockResolvedValue([]);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderClient();
    await waitFor(() => expect(screen.getByText('Pluie de Néons')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Retirer Pluie de Néons' }));
    expect(screen.queryByText('Pluie de Néons')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Annuler' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(screen.getByText('Pluie de Néons')).toBeInTheDocument();
    expect(api.unsaveReaction).not.toHaveBeenCalled();
  });

  it('saved illustration remove ✕: lapsing the undo window calls unsaveReaction with the illustration id and decrements the tab count', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(api.getMyList).mockResolvedValue([]);
    vi.mocked(api.getMyLikes).mockResolvedValue([]);
    vi.mocked(api.getSavedIllustrations).mockResolvedValue(savedIllustrations);
    vi.mocked(api.getLikedIllustrations).mockResolvedValue([]);
    vi.mocked(api.unsaveReaction).mockResolvedValue({ active: false, count: 0 });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderClient();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Ma liste 1' })).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Retirer Pluie de Néons' }));
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    await waitFor(() =>
      expect(api.unsaveReaction).toHaveBeenCalledWith({ targetType: 'illustration', targetId: 'i1' }),
    );
    expect(screen.getByRole('tab', { name: 'Ma liste 0' })).toBeInTheDocument();
  });

  it('liked illustration remove ✕ (Coups de cœur): hides the card, undo restores it, and lapsing the window calls unlikeReaction with the illustration id', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(api.getMyList).mockResolvedValue([]);
    vi.mocked(api.getMyLikes).mockResolvedValue([]);
    vi.mocked(api.getSavedIllustrations).mockResolvedValue([]);
    vi.mocked(api.getLikedIllustrations).mockResolvedValue(likedIllustrations);
    vi.mocked(api.unlikeReaction).mockResolvedValue({ active: false, count: 0 });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderClient();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Coups de cœur 1' })).toBeInTheDocument());
    await user.click(screen.getByRole('tab', { name: 'Coups de cœur 1' }));
    await waitFor(() => expect(screen.getByText('Étude d’encre')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Retirer Étude d’encre' }));
    expect(screen.queryByText('Étude d’encre')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Annuler' })).toBeInTheDocument();
    expect(api.unlikeReaction).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    await waitFor(() =>
      expect(api.unlikeReaction).toHaveBeenCalledWith({ targetType: 'illustration', targetId: 'i2' }),
    );
    expect(screen.getByRole('tab', { name: 'Coups de cœur 0' })).toBeInTheDocument();
  });

  // ── DR-12: Collections split (a Collection is a Work with format 'Illustration(s)') ──

  it('Ma liste: saved works render under "Œuvres" and saved collections under "Collections", linking to /oeuvre/:slug with no chapter progress', async () => {
    vi.mocked(api.getMyList).mockResolvedValue([listItems[0], savedCollection]);
    vi.mocked(api.getMyLikes).mockResolvedValue([]);
    vi.mocked(api.getSavedIllustrations).mockResolvedValue([]);
    vi.mocked(api.getLikedIllustrations).mockResolvedValue([]);
    renderClient();
    await waitFor(() => expect(screen.getByText('Atelier Encre')).toBeInTheDocument());

    expect(screen.getByRole('heading', { name: 'Œuvres 1' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Collections 1' })).toBeInTheDocument();

    // The regular work still reads/links into the reader with its chapter line.
    expect(screen.getByText('Ch. 5 sur 12')).toBeInTheDocument();

    // The collection links to the Œuvre page and shows no chapter-progress text.
    const link = screen.getByRole('link', { name: /Atelier Encre/ });
    expect(link).toHaveAttribute('href', '/oeuvre/atelier-encre');
    expect(link).not.toHaveTextContent('Non commencé');
  });

  it('Coups de cœur: liked collections render under a "Collections" heading and link to /oeuvre/:slug', async () => {
    vi.mocked(api.getMyList).mockResolvedValue([]);
    vi.mocked(api.getMyLikes).mockResolvedValue([likeItems[0], likedCollection]);
    const user = userEvent.setup();
    renderClient();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Coups de cœur 2' })).toBeInTheDocument());
    await user.click(screen.getByRole('tab', { name: 'Coups de cœur 2' }));

    expect(screen.getByRole('heading', { name: 'Œuvres 1' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Collections 1' })).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /Galerie Fauve/ });
    expect(link).toHaveAttribute('href', '/oeuvre/galerie-fauve');
  });

  it('Ma liste: a saved collection can still be removed like a work (unsaveReaction with its slug)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(api.getMyList).mockResolvedValue([savedCollection]);
    vi.mocked(api.getMyLikes).mockResolvedValue([]);
    vi.mocked(api.unsaveReaction).mockResolvedValue({ active: false, count: 0 });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderClient();
    await waitFor(() => expect(screen.getByText('Atelier Encre')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Retirer de ma liste' }));
    expect(screen.queryByText('Atelier Encre')).not.toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    await waitFor(() =>
      expect(api.unsaveReaction).toHaveBeenCalledWith({ targetType: 'work', targetId: 'atelier-encre' }),
    );
  });

  // ── Redesign P9b: counts line, « Trier » menu, « À reprendre » rail ──

  it('shows the « N œuvres suivies · N coups de cœur » line from the tab counts', async () => {
    vi.mocked(api.getMyList).mockResolvedValue(listItems);
    vi.mocked(api.getMyLikes).mockResolvedValue(likeItems);
    renderClient();
    expect(await screen.findByText(partsText('2 œuvres suivies 1 coup de cœur'))).toBeInTheDocument();
  });

  it('« Trier : alphabétique » reorders the cards client-side', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getMyList).mockResolvedValue([listItems[1], listItems[0]]); // API order: newest first
    vi.mocked(api.getMyLikes).mockResolvedValue([]);
    renderClient();
    await waitFor(() => expect(screen.getByText('Lames de Brume')).toBeInTheDocument());
    const titles = () => screen.getAllByRole('img').map((el) => el.getAttribute('aria-label'));
    expect(titles()).toEqual(['Onibi', 'Lames de Brume']);

    await user.click(screen.getByRole('combobox', { name: 'Trier' }));
    await user.click(screen.getByRole('option', { name: 'Trier : alphabétique' }));
    expect(titles()).toEqual(['Lames de Brume', 'Onibi']);
  });

  it('« À reprendre » lists the reading positions of works in the list (finished ones dropped)', async () => {
    vi.mocked(api.getMyList).mockResolvedValue(listItems);
    vi.mocked(api.getMyLikes).mockResolvedValue([]);
    vi.mocked(api.getReadingHistory).mockResolvedValueOnce({
      items: [
        { workSlug: 'lames-de-brume', workTitle: 'Lames de Brume', chapterNumber: 5, chapterTitle: null, page: 3, totalPages: 20, updatedAt: '2026-06-03T00:00:00.000Z' },
        { workSlug: 'pas-dans-la-liste', workTitle: 'Ailleurs', chapterNumber: 1, chapterTitle: null, page: 1, totalPages: 9, updatedAt: '2026-06-02T00:00:00.000Z' },
        { workSlug: 'onibi', workTitle: 'Onibi', chapterNumber: 14, chapterTitle: null, page: 9, totalPages: 9, updatedAt: '2026-06-01T00:00:00.000Z' },
      ],
      total: 3,
      page: 1,
      pageSize: 20,
      totalPages: 1,
    });
    renderClient();
    const rail = await screen.findByRole('region', { name: 'À reprendre' });
    expect(rail).toHaveTextContent('Ch. 5, planche 3 sur 20');
    expect(rail).not.toHaveTextContent('Ailleurs');
    expect(rail).not.toHaveTextContent('Onibi');
    expect(within(rail).getByRole('link')).toHaveAttribute('href', '/lecteur/lames-de-brume?chapitre=5&page=3');
  });

  // DR-14: the red block is the TERMINAL path only; a transient failure keeps the tab's skeleton.
  it('shows an error state with a working "Réessayer" retry on a terminal failure', async () => {
    vi.mocked(api.getMyList).mockRejectedValueOnce({ statusCode: 403, message: 'Interdit', error: 'FORBIDDEN' });
    vi.mocked(api.getMyLikes).mockResolvedValue([]);
    const user = userEvent.setup();
    renderClient();
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());

    vi.mocked(api.getMyList).mockResolvedValueOnce(listItems);
    await user.click(screen.getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(screen.getByText('Lames de Brume')).toBeInTheDocument());
  });

  // DR-14 F1 — a 5xx keeps the skeleton and retries; the red block never appears.
  it('keeps the skeleton and retries on a transient failure', async () => {
    vi.mocked(api.getMyList)
      .mockRejectedValueOnce({ statusCode: 500, message: 'Erreur', error: 'INTERNAL' })
      .mockResolvedValue(listItems);
    vi.mocked(api.getMyLikes).mockResolvedValue([]);
    renderClient();

    await waitFor(() => expect(api.getMyList).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Lames de Brume')).toBeInTheDocument());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
