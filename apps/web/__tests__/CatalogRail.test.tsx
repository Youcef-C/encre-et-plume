import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { TrendingWork, ActiveContest, EditorPickItem } from '@encre-et-plume/shared';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import CatalogRail from '../components/catalog/CatalogRail';

const contest: ActiveContest = {
  id: 'c1',
  category: 'CONCOURS',
  title: 'Prix du jeune mangaka 2026',
  subtitle: 'Doté par un éditeur · clôture 30 j',
  ctaLabel: 'Participer',
  href: '/concours',
};

const trending: TrendingWork[] = [
  { id: '1', slug: 'neon-sutra', rank: 1, title: 'Néon Sutra', cover: null, genre: 'Shōnen', likeCount: 8100, growthPct: 24, is18plus: false },
  { id: '2', slug: 'le-dernier-ronin', rank: 2, title: 'Le Dernier Ronin', cover: null, genre: 'Seinen', likeCount: 5700, growthPct: 18, is18plus: false },
  { id: '3', slug: 'encre-blanche', rank: 3, title: 'Encre Blanche', cover: null, genre: 'Josei', likeCount: 2200, growthPct: 12, is18plus: false },
];

const editorPicks: EditorPickItem[] = [
  { id: 'p1', workId: 'w-eb', workSlug: 'encre-blanche', title: 'Encre Blanche', cover: 'https://cdn.test/eb.jpg', genre: 'Josei', is18plus: false, pickedBy: 'Maison Tsubaki' },
];

describe('CatalogRail (DR-2 FE-7)', () => {
  it('renders the "Actualités" concours card with a "Participer" link (F15)', () => {
    render(<CatalogRail contest={contest} trending={trending} editorPicks={editorPicks} />);
    expect(screen.getByText('Actualités')).toBeInTheDocument();
    expect(screen.getByText('Prix du jeune mangaka 2026')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Participer' })).toHaveAttribute('href', '/concours');
  });

  it('hides the concours card when there is no active contest', () => {
    render(<CatalogRail contest={null} trending={trending} editorPicks={editorPicks} />);
    expect(screen.queryByText('Prix du jeune mangaka 2026')).not.toBeInTheDocument();
  });

  it('lists the "en vogue cette semaine" top-3 as Actualités lines with genre and growth', () => {
    render(<CatalogRail contest={contest} trending={trending} editorPicks={editorPicks} />);
    const link = screen.getByRole('link', { name: /néon sutra en vogue cette semaine/i });
    expect(link).toHaveAttribute('href', '/oeuvre/neon-sutra');
    expect(link).toHaveTextContent(/Shōnen.*24%/);
    expect(screen.getAllByRole('link', { name: /en vogue cette semaine/i })).toHaveLength(3);
  });

  // Task 31: the redesign rail: a 3/4 cover, the title in bold, then « Repéré par … » and the genre (no « · », no blurb).
  it('renders each « SÉLECTION ÉDITEUR » pick as the work: cover, title, who picked it and the genre, one link', () => {
    render(<CatalogRail contest={contest} trending={trending} editorPicks={editorPicks} />);
    expect(screen.getByText('SÉLECTION ÉDITEUR')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /Encre Blanche Repéré par Maison Tsubaki Josei/ });
    expect(link).toHaveAttribute('href', '/oeuvre/encre-blanche');
    expect(within(link).getByText('Encre Blanche', { selector: 'b' })).toBeInTheDocument();
    expect(within(link).getByText('Repéré par Maison Tsubaki').parentElement).toHaveTextContent('Repéré par Maison Tsubaki Josei');
    expect(link.querySelector('[aria-hidden="true"]')).toHaveStyle({ backgroundImage: 'url(https://cdn.test/eb.jpg)' });
    expect(link).not.toHaveTextContent('·');
    expect(screen.queryByText(/repéré par une maison partenaire/)).toBeNull();
  });

  it('blurs an 18+ pick\'s cover until the viewer is age-cleared (DR-10)', () => {
    render(<CatalogRail contest={null} trending={[]} editorPicks={[{ ...editorPicks[0], is18plus: true }]} />);
    expect(screen.getByRole('img', { name: 'Œuvre 18+' })).toBeInTheDocument();
  });

  it('renders nothing when every feed is empty', () => {
    const { container } = render(<CatalogRail contest={null} trending={[]} editorPicks={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('hides the editor-pick block when there are no picks', () => {
    render(<CatalogRail contest={contest} trending={trending} editorPicks={[]} />);
    expect(screen.queryByText('SÉLECTION ÉDITEUR')).not.toBeInTheDocument();
  });
});
