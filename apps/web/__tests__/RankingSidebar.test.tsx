import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { TrendingWork } from '@encre-et-plume/shared';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import RankingSidebar from '../components/RankingSidebar';

const base = { cover: null, genre: 'Seinen', likeCount: 100, is18plus: false };
const items: TrendingWork[] = [
  { ...base, id: '1', slug: 'neon-sutra', rank: 1, title: 'Néon Sutra', growthPct: 18 },
  { ...base, id: '2', slug: 'onibi', rank: 2, title: 'Onibi', growthPct: 0 },
  { ...base, id: '4', slug: 'vertige', rank: 4, title: 'Vertige', growthPct: -2 },
];

describe('RankingSidebar — « Classement · cette semaine »', () => {
  it('renders the head verbatim', () => {
    render(<RankingSidebar items={items} />);
    expect(screen.getByRole('heading', { name: 'Classement' })).toBeInTheDocument();
    expect(screen.getByText('cette semaine')).toBeInTheDocument();
  });

  it('pads the rank and links each row to the work page', () => {
    render(<RankingSidebar items={items} />);
    expect(screen.getByText('01')).toBeInTheDocument();
    expect(screen.getByText('04')).toBeInTheDocument();
    expect(screen.getByText('Néon Sutra').closest('a')).toHaveAttribute('href', '/oeuvre/neon-sutra');
  });

  it('draws a rise in red, a flat week as « – » and a fall with a minus sign', () => {
    render(<RankingSidebar items={items} />);
    expect(screen.getByText('＋18 %').parentElement).toHaveStyle({ color: 'var(--red-text)' });
    expect(screen.getByText('–').parentElement).toHaveStyle({ color: 'var(--muted2)' });
    expect(screen.getByText('−2 %')).toBeInTheDocument();
  });

  it('renders the footer link to /classement, even when empty', () => {
    render(<RankingSidebar items={[]} />);
    expect(screen.getByText(/aucun classement pour l.instant/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /voir le classement complet/i })).toHaveAttribute('href', '/classement');
  });
});
