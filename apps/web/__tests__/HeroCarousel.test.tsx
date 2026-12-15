import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FeaturedWork, ReadingHistoryEntry, WorkDetail } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';

const mockPush = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    getReactionState: vi.fn(),
    saveReaction: vi.fn(),
    unsaveReaction: vi.fn(),
    getWork: vi.fn(),
    getWorkChapters: vi.fn(),
  };
});

import * as api from '../lib/api';
import HeroCarousel from '../components/HeroCarousel';

// <Parts> lines render each part in its own span: match the whole line by its text content.
const partsText = (text: string | RegExp) => (_: string, el: Element | null) =>
  !!el?.classList.contains('ep-parts') && (typeof text === 'string' ? el.textContent === text : text.test(el.textContent ?? ''));

const slides: FeaturedWork[] = [
  { id: '1', slug: 'neon-sutra', title: 'Néon Sutra', cover: null, meta: 'Léa B. × Hugo D. · 20 ch.', genre: 'Shōnen', is18plus: false },
  { id: '2', slug: 'lames-de-brume', title: 'Lames de Brume', cover: null, meta: 'Camille R. · 12 ch.', genre: 'Seinen', is18plus: false },
];

const slides18: FeaturedWork[] = [{ ...slides[0]!, is18plus: true }];

function renderCarousel(account: null | { id: string } = null, history: ReadingHistoryEntry[] = []) {
  return render(
    <SessionContext.Provider
      value={{ account: account as never, loading: false, refresh: vi.fn(), logout: vi.fn() }}
    >
      <HeroCarousel slides={slides} history={history} />
    </SessionContext.Provider>,
  );
}

const neonDetail = {
  slug: 'neon-sutra',
  genre: 'Seinen',
  themes: ['Thriller', 'Polar'],
  chapterCount: 12,
  synopsis: 'Aya attend sur le quai depuis trois heures.',
  team: [
    { id: 'u1', name: 'Maya Chen', slug: 'maya-chen', role: 'dessinateur', city: null, avatar: null },
    { id: 'u2', name: 'Théo Lambert', slug: 'theo-lambert', role: 'scenariste', city: null, avatar: null },
  ],
} as unknown as WorkDetail;

beforeEach(() => {
  mockPush.mockClear();
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.mocked(api.getReactionState).mockResolvedValue({});
  // Details stay pending by default so the slide-only assertions see the fallback meta line.
  vi.mocked(api.getWork).mockReturnValue(new Promise(() => {}));
  vi.mocked(api.getWorkChapters).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('HeroCarousel', () => {
  it('renders the first slide title and, until its details load, the slide meta', () => {
    renderCarousel();
    expect(screen.getByTestId('hero-slide-title')).toHaveTextContent('Néon Sutra');
    expect(screen.getByText('Léa B. × Hugo D. · 20 ch.')).toBeInTheDocument();
  });

  it('fills the redesign hero from the work: eyebrow, synopsis, genre – theme – chapters, credits bar', async () => {
    vi.mocked(api.getWork).mockResolvedValue(neonDetail);
    vi.mocked(api.getWorkChapters).mockResolvedValue({
      items: [{ id: 'c12', number: 12, title: null, plancheCount: 20, publishedAt: '2026-01-02T10:00:00.000Z', likeCount: 0, locked: false, lockReason: null }],
      total: 12,
      page: 2,
      pageSize: 10,
      totalPages: 2,
    });
    const { container } = renderCarousel();
    expect(await screen.findByText('Aya attend sur le quai depuis trois heures.')).toBeInTheDocument();
    // 12 chapters, 10 per page → the latest chapter sits on page 2.
    expect(api.getWorkChapters).toHaveBeenCalledWith('neon-sutra', 2);
    expect(await screen.findByText(partsText(/^Chapitre 12 publié/))).toBeInTheDocument();
    expect(screen.getByText(partsText('Seinen Thriller 12 chapitres'))).toBeInTheDocument();
    expect(screen.queryByText('Polar')).not.toBeInTheDocument();
    const credits = container.querySelector('.acc-hero-credits') as HTMLElement;
    expect(within(credits).getByRole('link', { name: /Maya Chen dessin/ })).toHaveAttribute('href', '/maya-chen');
    expect(within(credits).getByRole('link', { name: /Théo Lambert scénario/ })).toHaveAttribute('href', '/theo-lambert');
  });

  it('offers « Reprendre au ch. N » into the reader when the viewer has progress on the slide', () => {
    const entry: ReadingHistoryEntry = {
      workSlug: 'neon-sutra', workTitle: 'Néon Sutra', chapterNumber: 9, chapterTitle: null, page: 14, totalPages: 22, updatedAt: '2026-12-01T00:00:00.000Z',
    };
    renderCarousel({ id: 'a1' }, [entry]);
    expect(screen.getByRole('link', { name: 'Reprendre au ch. 9' })).toHaveAttribute('href', '/lecteur/neon-sutra?chapitre=9&page=14');
  });

  it('shows no « Reprendre » without progress on the slide', () => {
    renderCarousel();
    expect(screen.queryByRole('link', { name: /reprendre au ch/i })).not.toBeInTheDocument();
  });

  it('has no arrow buttons: the dots are the only slide control', () => {
    renderCarousel();
    expect(screen.queryByRole('button', { name: /diapositive (suivante|précédente)/i })).not.toBeInTheDocument();
    const dots = screen.getAllByRole('button', { name: /^Diapositive \d sur 2$/ });
    expect(dots).toHaveLength(2);
    expect(dots[0]).toHaveAccessibleName('Diapositive 1 sur 2');
    expect(dots[0]).toHaveAttribute('aria-current', 'true');
  });

  it('clicking a dot shows its slide and marks it current', async () => {
    const user = userEvent.setup();
    renderCarousel();
    await user.click(screen.getByRole('button', { name: 'Diapositive 2 sur 2' }));
    expect(screen.getByTestId('hero-slide-title')).toHaveTextContent('Lames de Brume');
    expect(screen.getByRole('button', { name: 'Diapositive 2 sur 2' })).toHaveAttribute('aria-current', 'true');
  });

  it('←/→ on a focused dot move the slide (wrapping) and keep focus on the current dot', async () => {
    const user = userEvent.setup();
    renderCarousel();
    const [first, second] = screen.getAllByRole('button', { name: /^Diapositive \d sur 2$/ });
    first!.focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByTestId('hero-slide-title')).toHaveTextContent('Lames de Brume');
    expect(second).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByTestId('hero-slide-title')).toHaveTextContent('Néon Sutra');
    expect(first).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByTestId('hero-slide-title')).toHaveTextContent('Lames de Brume');
  });

  it('announces the active slide title politely', () => {
    renderCarousel();
    expect(screen.getByRole('status')).toHaveTextContent('Néon Sutra');
  });

  it('auto-advances after 6s when motion is not reduced', () => {
    vi.useFakeTimers();
    renderCarousel();
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(screen.getByTestId('hero-slide-title')).toHaveTextContent('Lames de Brume');
  });

  it('does not auto-advance when prefers-reduced-motion is set', () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.useFakeTimers();
    renderCarousel();
    vi.advanceTimersByTime(10_000);
    expect(screen.getByTestId('hero-slide-title')).toHaveTextContent('Néon Sutra');
  });

  it('"Lire maintenant" links to the work page', () => {
    renderCarousel();
    expect(screen.getByRole('link', { name: /lire maintenant/i })).toHaveAttribute('href', '/oeuvre/neon-sutra');
  });

  it('anonymous "＋ Ma liste" click redirects to /connexion', async () => {
    const user = userEvent.setup();
    renderCarousel(null);
    await user.click(screen.getByRole('button', { name: /ma liste/i }));
    expect(mockPush).toHaveBeenCalledWith('/connexion?redirect=%2F');
  });

  it('DR-9: authenticated "＋ Ma liste" click toggles aria-pressed and calls saveReaction, no redirect', async () => {
    const user = userEvent.setup();
    vi.mocked(api.saveReaction).mockResolvedValue({ active: true, count: 1 });
    renderCarousel({ id: 'a1' });
    const btn = screen.getByRole('button', { name: 'Ajouter à ma liste' });
    expect(btn).toHaveAttribute('aria-pressed', 'false');
    await user.click(btn);
    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Retirer de ma liste' })).toHaveAttribute('aria-pressed', 'true');
    expect(api.saveReaction).toHaveBeenCalledWith({ targetType: 'work', targetId: 'neon-sutra' });
  });

  // ── DR-10: 18+ blur + badge ──────────────────────────────────────────────────

  it('blurs the slide cover and shows an "18+" badge for an 18+ featured work', () => {
    render(
      <SessionContext.Provider value={{ account: null, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
        <HeroCarousel slides={slides18} />
      </SessionContext.Provider>,
    );
    expect(screen.getByLabelText('Œuvre 18+')).toBeInTheDocument();
  });
});
