import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ProfileReviewItem } from '@encre-et-plume/shared';

vi.mock('../lib/api', () => ({ getProfileReviews: vi.fn() }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import * as api from '../lib/api';
import ProfileReviews from '../components/ProfileReviews';

const review = (o: Partial<ProfileReviewItem> = {}): ProfileReviewItem => ({
  id: 'r2',
  work: { slug: 'lames-de-brume', title: 'Lames de Brume' },
  storyRating: 5,
  artRating: 4,
  text: 'Un trait superbe, une intrigue qui tient.',
  createdAt: '2026-12-01T10:00:00.000Z',
  ...o,
});

beforeEach(() => vi.clearAllMocks());

describe('ProfileReviews (F-3 / PUB-3 « Avis » tab)', () => {
  it('lists the person’s reviews with the work link, both notes and the text', async () => {
    vi.mocked(api.getProfileReviews).mockResolvedValue({ items: [review()], nextCursor: null });
    render(<ProfileReviews slug="yuki" ownerName="Yuki" />);
    expect(await screen.findByRole('link', { name: 'Lames de Brume' })).toHaveAttribute('href', '/oeuvre/lames-de-brume');
    expect(screen.getByText('Histoire 5 / 5')).toBeInTheDocument();
    expect(screen.getByText('Dessin 4 / 5')).toBeInTheDocument();
    expect(screen.getByText('Un trait superbe, une intrigue qui tient.')).toBeInTheDocument();
    expect(screen.getByText('1 décembre 2026')).toBeInTheDocument();
    expect(api.getProfileReviews).toHaveBeenCalledWith('yuki');
    expect(screen.queryByRole('button', { name: "Voir plus d'avis" })).not.toBeInTheDocument();
  });

  it('pages with « Voir plus d’avis »', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getProfileReviews)
      .mockResolvedValueOnce({ items: [review()], nextCursor: 'r2' })
      .mockResolvedValueOnce({ items: [review({ id: 'r1', work: { slug: 'kuro', title: 'Kuro' } })], nextCursor: null });
    render(<ProfileReviews slug="yuki" ownerName="Yuki" />);
    await user.click(await screen.findByRole('button', { name: "Voir plus d'avis" }));
    expect(await screen.findByRole('link', { name: 'Kuro' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Lames de Brume' })).toBeInTheDocument();
    expect(api.getProfileReviews).toHaveBeenLastCalledWith('yuki', 'r2');
    expect(screen.queryByRole('button', { name: "Voir plus d'avis" })).not.toBeInTheDocument();
  });

  it('a failed next page says so and keeps the list', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getProfileReviews)
      .mockResolvedValueOnce({ items: [review()], nextCursor: 'r2' })
      .mockRejectedValueOnce({ statusCode: 500, message: 'boom' });
    render(<ProfileReviews slug="yuki" ownerName="Yuki" />);
    await user.click(await screen.findByRole('button', { name: "Voir plus d'avis" }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Impossible de charger plus d'avis, réessayez.");
    expect(screen.getByRole('link', { name: 'Lames de Brume' })).toBeInTheDocument();
  });

  it('says when the person has published no review yet', async () => {
    vi.mocked(api.getProfileReviews).mockResolvedValue({ items: [], nextCursor: null });
    render(<ProfileReviews slug="yuki" ownerName="Yuki" />);
    expect(await screen.findByText("Yuki n'a publié aucun avis pour l'instant.")).toBeInTheDocument();
  });

  it('shows a skeleton while loading', () => {
    vi.mocked(api.getProfileReviews).mockReturnValue(new Promise(() => {}));
    render(<ProfileReviews slug="yuki" ownerName="Yuki" />);
    expect(screen.getByRole('status', { name: 'Chargement des avis…' })).toBeInTheDocument();
  });

  it('a terminal error offers Réessayer', async () => {
    vi.mocked(api.getProfileReviews).mockRejectedValueOnce({ statusCode: 404, message: 'Profil introuvable.' }).mockResolvedValue({ items: [], nextCursor: null });
    const user = userEvent.setup();
    render(<ProfileReviews slug="yuki" ownerName="Yuki" />);
    await user.click(await screen.findByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(api.getProfileReviews).toHaveBeenCalledTimes(2));
  });
});
