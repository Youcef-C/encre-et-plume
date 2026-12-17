import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { NewsArticle, NewsListItem } from '@encre-et-plume/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return { ...actual, getNews: vi.fn(), getNewsArticle: vi.fn() };
});
const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({ push, back: vi.fn() })),
  useSearchParams: vi.fn(() => new URLSearchParams('')),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import * as api from '../lib/api';
import { useSearchParams } from 'next/navigation';
import NewsFeedClient from '../components/news/NewsFeedClient';
import ArticleClient from '../components/news/ArticleClient';

const item = (over: Partial<NewsListItem> = {}): NewsListItem => ({
  id: 'a1',
  title: 'Live de sortie',
  category: 'evenement',
  excerpt: 'Un extrait.',
  coverImage: null,
  publishedAt: '2026-06-20T10:00:00.000Z',
  ...over,
});

const article = (over: Partial<NewsArticle> = {}): NewsArticle => ({
  ...item(),
  body: '',
  bodyHtml: '<p><strong>Chapeau</strong></p><blockquote>Une citation</blockquote>',
  readMinutes: 4,
  author: { id: 'u1', displayName: 'Modération Encre & Plume', avatar: null, profileSlug: 'redaction' },
  contest: null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams('') as unknown as ReturnType<typeof useSearchParams>);
});

describe('news page spacing', () => {
  it('the feed and the article keep the public page padding, so the display title clears the header', async () => {
    vi.mocked(api.getNews).mockResolvedValue({ items: [], nextCursor: null });
    vi.mocked(api.getNewsArticle).mockResolvedValue(article());
    const feed = render(<NewsFeedClient />);
    await screen.findByText('Aucune actualité');
    expect((feed.container.firstChild as HTMLElement).style.padding).toBe('40px 20px 60px');
    feed.unmount();
    const page = render(<ArticleClient id="a1" />);
    await screen.findByRole('heading', { level: 1, name: 'Live de sortie' });
    expect((page.container.firstChild as HTMLElement).style.padding).toBe('40px 20px 60px');
  });
});

describe('NewsFeedClient', () => {
  it('lists articles with a category badge, excerpt, date and a link to the article', async () => {
    vi.mocked(api.getNews).mockResolvedValue({ items: [item(), item({ id: 'a2', title: 'Néon', category: 'a_chaud' })], nextCursor: null });
    render(<NewsFeedClient />);
    const link = await screen.findByRole('link', { name: /Live de sortie/ });
    expect(link).toHaveAttribute('href', '/actualites/a1');
    expect(screen.getByRole('heading', { level: 2, name: /Live de sortie/ })).toBeInTheDocument();
    expect(screen.getAllByText('Événement').length).toBeGreaterThan(0);
    expect(screen.getAllByText('À chaud').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Un extrait.')[0]).toBeInTheDocument();
  });

  it('shows « Aucune actualité » on an empty feed', async () => {
    vi.mocked(api.getNews).mockResolvedValue({ items: [], nextCursor: null });
    render(<NewsFeedClient />);
    expect(await screen.findByText('Aucune actualité')).toBeInTheDocument();
  });

  it('shows a retry affordance on a terminal failure', async () => {
    vi.mocked(api.getNews).mockRejectedValueOnce(Object.assign(new Error('x'), { statusCode: 400 }));
    vi.mocked(api.getNews).mockResolvedValue({ items: [item()], nextCursor: null });
    render(<NewsFeedClient />);
    await userEvent.click(await screen.findByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByText('Live de sortie')).toBeInTheDocument();
  });

  it('reads the category from the URL and filters the request; chips auto-apply', async () => {
    vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams('category=a_chaud') as unknown as ReturnType<typeof useSearchParams>);
    vi.mocked(api.getNews).mockResolvedValue({ items: [], nextCursor: null });
    render(<NewsFeedClient />);
    await waitFor(() => expect(api.getNews).toHaveBeenCalledWith({ category: 'a_chaud' }));
    expect(screen.getByRole('button', { name: 'À chaud' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Concours' }));
    expect(push).toHaveBeenCalledWith('/actualites?category=concours');
    await userEvent.click(screen.getByRole('button', { name: 'Tout' }));
    expect(push).toHaveBeenCalledWith('/actualites');
  });

  it('loads the next page with the cursor', async () => {
    vi.mocked(api.getNews)
      .mockResolvedValueOnce({ items: [item()], nextCursor: 'a1' })
      .mockResolvedValueOnce({ items: [item({ id: 'a2', title: 'Deuxième' })], nextCursor: null });
    render(<NewsFeedClient />);
    await userEvent.click(await screen.findByRole('button', { name: 'Afficher plus' }));
    expect(await screen.findByText('Deuxième')).toBeInTheDocument();
    expect(api.getNews).toHaveBeenLastCalledWith({ category: undefined, cursor: 'a1' });
    expect(screen.queryByRole('button', { name: 'Afficher plus' })).not.toBeInTheDocument();
  });
});

describe('ArticleClient', () => {
  it('renders badge, h1, byline, reading time, the body html and a back link', async () => {
    vi.mocked(api.getNewsArticle).mockResolvedValue(article());
    const { container } = render(<ArticleClient id="a1" />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Live de sortie' })).toBeInTheDocument();
    expect(screen.getByText('Modération Encre & Plume')).toBeInTheDocument();
    expect(screen.getByText(/4 min de lecture/)).toBeInTheDocument();
    expect(screen.getByText('Événement')).toBeInTheDocument();
    expect(container.querySelector('.ep-news-body blockquote')?.textContent).toBe('Une citation');
    expect(screen.getByRole('link', { name: /Actualités/ })).toHaveAttribute('href', '/actualites');
    expect(container.querySelector('img')).toBeNull(); // no hero when the article has none
    expect(screen.queryByText('Concours lié')).not.toBeInTheDocument();
  });

  it('AD-8: renders the rich body through RichTextView: headings, lists, a video placeholder and a file, no raw tags', async () => {
    vi.mocked(api.getNewsArticle).mockResolvedValue(
      article({
        bodyHtml:
          '<h2>Le programme</h2><ul><li>Trames</li><li>Encrage</li></ul><div data-video-provider="youtube" data-video-id="dQw4w9WgXcQ"></div>' +
          '<a data-attachment="" data-name="programme.pdf" data-size="2048" href="https://cdn.test/programme.pdf" rel="noopener noreferrer">programme.pdf</a>',
      }),
    );
    const { container } = render(<ArticleClient id="a1" />);
    expect(await screen.findByRole('heading', { level: 2, name: 'Le programme' })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Trames', 'Encrage']);
    expect(await screen.findByRole('button', { name: 'Lire la vidéo sur YouTube' })).toBeInTheDocument(); // mounted after the HTML
    expect(container.querySelector('iframe')).toBeNull();
    expect(screen.getByRole('link', { name: /programme\.pdf/ })).toHaveTextContent('Télécharger');
    expect(container.querySelector('article')?.textContent).not.toContain('<');
  });

  it('shows the hero image when there is one', async () => {
    vi.mocked(api.getNewsArticle).mockResolvedValue(article({ coverImage: 'https://cdn.e.fr/h.jpg' }));
    const { container } = render(<ArticleClient id="a1" />);
    await screen.findByRole('heading', { level: 1 });
    expect(container.querySelector('img')).toHaveAttribute('src', 'https://cdn.e.fr/h.jpg');
  });

  it('shows the linked contest sidebar with its rewards and a link to the contest', async () => {
    vi.mocked(api.getNewsArticle).mockResolvedValue(
      article({ contest: { id: 'c1', title: 'Prix du jeune mangaka 2026', theme: 'Ombre et lumière', endsAt: '2026-07-20T00:00:00.000Z', prizes: ['Contrat', 'Tablette'], href: '/concours' } }),
    );
    render(<ArticleClient id="a1" />);
    expect(await screen.findByText('Concours lié')).toBeInTheDocument();
    expect(screen.getByText('Prix du jeune mangaka 2026')).toBeInTheDocument();
    expect(screen.getByText(/Ombre et lumière/)).toBeInTheDocument();
    expect(screen.getByText('Tablette')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Voir le concours/ })).toHaveAttribute('href', '/concours');
  });

  it('shows a 404 state for a missing article', async () => {
    vi.mocked(api.getNewsArticle).mockRejectedValue(Object.assign(new Error('nf'), { statusCode: 404 }));
    render(<ArticleClient id="a1" />);
    expect(await screen.findByRole('heading', { name: 'Article introuvable' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Actualités/ })).toHaveAttribute('href', '/actualites');
  });
});
