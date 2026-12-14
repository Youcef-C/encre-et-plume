// DR-12 iter2 (FE-8 · V7) — the Galerie "Collections" cards grid: cover + title + artist +
// "N illustrations · collection", each card a focusable link to /oeuvre/:slug; empty / loading /
// error states.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { CollectionCard } from '@encre-et-plume/shared';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import CollectionCardsGrid from '../components/galerie/CollectionCardsGrid';

// <Parts> lines render each part in its own span: match the whole line by its text content.
const partsText = (text: string | RegExp) => (_: string, el: Element | null) =>
  !!el?.classList.contains('ep-parts') && (typeof text === 'string' ? el.textContent === text : text.test(el.textContent ?? ''));

const cards: CollectionCard[] = [
  { id: 'w1', slug: 'carnet-d-encre', title: "Carnet d'Encre", cover: null, count: 3, artistName: 'Yuki Moreau', likeCount: 1200 },
  { id: 'w2', slug: 'nuits-blanches', title: 'Nuits Blanches', cover: 'https://cdn/x.jpg', count: 1, artistName: 'Léo Sato', likeCount: 4 },
];

describe('CollectionCardsGrid (DR-12 iter2 FE-8)', () => {
  it('renders each collection as a focusable link to its œuvre page with title, artist and count', () => {
    render(<CollectionCardsGrid state="ready" items={cards} onRetry={() => {}} />);

    const link = screen.getByRole('link', { name: /Carnet d'Encre/ });
    expect(link).toHaveAttribute('href', '/oeuvre/carnet-d-encre');
    expect(screen.getByText('Yuki Moreau')).toBeInTheDocument();
    expect(screen.getByText(partsText(/^3 illustrations collection /))).toBeInTheDocument();
    // singular
    expect(screen.getByText(partsText(/^1 illustration collection /))).toBeInTheDocument();
  });

  it('shows each collection\'s ♥ like count (consistent with the Catalogue/Galerie cards)', () => {
    render(<CollectionCardsGrid state="ready" items={cards} onRetry={() => {}} />);
    // formatLikeCount(1200) -> "1,2k"; accessible label spells out "j'aime".
    expect(screen.getByText('1,2k')).toBeInTheDocument();
    expect(screen.getByLabelText("1,2k j'aime")).toBeInTheDocument();
    expect(screen.getByLabelText("4 j'aime")).toBeInTheDocument();
  });

  it('shows the empty state "Aucune collection"', () => {
    render(<CollectionCardsGrid state="empty" items={[]} onRetry={() => {}} />);
    expect(screen.getByText('Aucune collection')).toBeInTheDocument();
  });

  it('shows a loading skeleton', () => {
    render(<CollectionCardsGrid state="loading" items={[]} onRetry={() => {}} />);
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('shows an error with a retry button', () => {
    const onRetry = vi.fn();
    render(<CollectionCardsGrid state="error" items={[]} onRetry={onRetry} />);
    screen.getByRole('button', { name: 'Réessayer' }).click();
    expect(onRetry).toHaveBeenCalled();
  });
});
