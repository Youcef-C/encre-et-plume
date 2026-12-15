import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { RankingEntry, TopCreatorsResponse } from '@encre-et-plume/shared';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import TopCreators, { artistsFromRanking, artistsFromTopCreators } from '../components/TopCreators';

const top: TopCreatorsResponse = {
  artist: { id: 'a1', name: 'Yuki Moreau', slug: 'dr1-yuki-moreau', avatar: null, role: 'dessinateur' },
  scenarist: { id: 's1', name: 'Camille Roux', slug: 'dr1-camille-roux', avatar: null, role: 'scenariste' },
};

describe('TopCreators — « Artistes populaires »', () => {
  it('renders the head, each name, role and a « Suivre » link to the profile', () => {
    render(<TopCreators artists={artistsFromTopCreators(top)} />);
    expect(screen.getByRole('heading', { name: 'Artistes populaires' })).toBeInTheDocument();
    expect(screen.getByText('dessin & scénario')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Yuki Moreau' })).toHaveAttribute('href', '/dr1-yuki-moreau');
    expect(screen.getByText('Dessin')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Suivre Camille Roux' })).toHaveAttribute('href', '/dr1-camille-roux');
  });

  it('the top-creators fallback drops a missing side', () => {
    expect(artistsFromTopCreators({ artist: null, scenarist: top.scenarist })).toHaveLength(1);
  });

  it('maps the créateurs ranking (top five) to cards', () => {
    const entries: RankingEntry[] = Array.from({ length: 7 }, (_, i) => ({
      rank: i + 1, id: `p${i}`, title: `Artiste ${i}`, meta: 'Scénario', cover: null, href: `/artiste-${i}`, is18plus: false,
    }));
    const artists = artistsFromRanking(entries);
    expect(artists).toHaveLength(5);
    expect(artists[0]).toEqual({ id: 'p0', name: 'Artiste 0', href: '/artiste-0', avatar: null, role: 'Scénario' });
  });
});
