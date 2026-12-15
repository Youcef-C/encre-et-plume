// DR-5 — trending band (redesign P6): ONE dark band for the rank-1 item; its thumbnail opens the
// "Aperçu rapide" quick preview, its CTA links to the illustration.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { GalleryFeatureCard } from '@encre-et-plume/shared';
import TrendingFeature from '../components/galerie/TrendingFeature';

const items: GalleryFeatureCard[] = [
  {
    id: 'i1',
    title: 'Pluie de Néons',
    artistName: 'Yuki Moreau',
    artistSlug: 'dr1-yuki-moreau',
    category: 'couvertures',
    categoryLabel: 'Couvertures',
    likeCount: 12400,
    thumbnail: null,
    rank: 1,
    is18plus: false,
  },
  {
    id: 'i2',
    title: 'Onibi · Esprit du feu',
    artistName: 'Inès Khelifi',
    artistSlug: null,
    category: 'personnages',
    categoryLabel: 'Personnages',
    likeCount: 9700,
    thumbnail: null,
    rank: 2,
    is18plus: false,
  },
];

describe('TrendingFeature (redesign P6 band)', () => {
  it('renders the rank-1 item only, with its quick-preview thumbnail and "Voir l\'illustration" link', () => {
    render(<TrendingFeature items={items} onQuickPreview={() => {}} />);
    expect(screen.getByRole('button', { name: 'Aperçu rapide de Pluie de Néons' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: "Voir l'illustration" })).toHaveAttribute('href', '/illustration/i1');
    expect(screen.queryByText('Onibi · Esprit du feu')).not.toBeInTheDocument();
  });

  it('renders nothing without trending items', () => {
    const { container } = render(<TrendingFeature items={[]} onQuickPreview={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('clicking the thumbnail opens its preview without navigating', () => {
    const onQuickPreview = vi.fn();
    render(<TrendingFeature items={items} onQuickPreview={onQuickPreview} />);
    fireEvent.click(screen.getByRole('button', { name: 'Aperçu rapide de Pluie de Néons' }));
    expect(onQuickPreview).toHaveBeenCalledWith('i1');
  });

  // ── DR-10: 18+ blur + badge ──────────────────────────────────────────────────

  it('blurs the cover and shows an "18+" badge for an 18+ feature card', () => {
    render(<TrendingFeature items={[{ ...items[0]!, is18plus: true }]} onQuickPreview={() => {}} />);
    expect(screen.getByLabelText('Illustration 18+')).toBeInTheDocument();
  });

  it('does not blur or badge a non-18+ feature card', () => {
    render(<TrendingFeature items={items} onQuickPreview={() => {}} />);
    expect(screen.queryByLabelText('Illustration 18+')).not.toBeInTheDocument();
  });

  it('QA round-1 regression: the cover box keeps its exact 76px height and holds the 18+ overlay', () => {
    render(<TrendingFeature items={[{ ...items[0]!, is18plus: true }]} onQuickPreview={() => {}} />);
    expect(screen.getByTestId('trending-feature-cover')).toHaveStyle({ height: '76px' });
    expect(screen.getByTestId('trending-feature-cover')).toContainElement(screen.getByLabelText('Illustration 18+'));
  });
});
