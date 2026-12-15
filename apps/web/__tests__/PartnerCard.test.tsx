import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PartnerCard as PartnerCardData } from '@encre-et-plume/shared';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import PartnerCard from '../components/trouver/PartnerCard';

const theo: PartnerCardData = {
  userId: 'acc-theo',
  slug: 'mc1-theo-m',
  name: 'Théo M.',
  avatarUrl: null,
  role: 'dessinateur',
  location: 'Auvergne-Rhône-Alpes',
  styleTags: ['Encre dense'],
  genreTags: ['Seinen'],
  portfolioThumbs: ['https://cdn.example/theo-0.jpg'],
  availability: 'disponible',
};

describe('PartnerCard', () => {
  it('renders name, role, location + availability chips, and both tag families', () => {
    render(<PartnerCard partner={theo} onProposer={() => {}} />);
    expect(screen.getByText('Théo M.')).toBeInTheDocument();
    expect(screen.getByText('Dessin')).toBeInTheDocument();
    expect(screen.getByText('Auvergne-Rhône-Alpes')).toBeInTheDocument();
    expect(screen.getByText('Disponible')).toBeInTheDocument();
    expect(screen.getByText('Seinen')).toBeInTheDocument();
    expect(screen.getByText('Encre dense')).toBeInTheDocument();
  });

  it('shows the first portfolio piece as the cover with descriptive alt text, else the hatch', () => {
    const { unmount } = render(<PartnerCard partner={theo} onProposer={() => {}} />);
    const img = screen.getByAltText('Extrait du portfolio de Théo M.') as HTMLImageElement;
    expect(img.src).toContain('theo-0.jpg');
    unmount();
    // no portfolio piece → a decorative hatch placeholder, never a broken <img>
    render(<PartnerCard partner={{ ...theo, portfolioThumbs: [] }} onProposer={() => {}} />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('links "Profil" to the partner profile with an accessible name', () => {
    render(<PartnerCard partner={theo} onProposer={() => {}} />);
    const link = screen.getByRole('link', { name: 'Profil de Théo M.' });
    expect(link).toHaveAttribute('href', '/mc1-theo-m');
  });

  it('calls onProposer with the partner from the "⋯" menu', async () => {
    const onProposer = vi.fn();
    render(<PartnerCard partner={theo} onProposer={onProposer} />);
    await userEvent.click(screen.getByRole('button', { name: 'Actions pour Théo M.' }));
    expect(screen.getByRole('menuitem', { name: 'Voir le profil' })).toHaveAttribute('href', '/mc1-theo-m');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Proposer une collaboration à Théo M.' }));
    expect(onProposer).toHaveBeenCalledWith(theo);
  });

  it('opens the "Contacter" dialog for the partner', async () => {
    render(<PartnerCard partner={theo} onProposer={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'Contacter Théo M.' }));
    const dialog = screen.getByRole('dialog', { name: 'Contacter Théo M.' });
    expect(dialog).toBeInTheDocument();
    // Envoyer stays disabled until a message is typed.
    expect(screen.getByRole('button', { name: 'Envoyer' })).toBeDisabled();
  });

  it('shows the scénariste role and no location chip when location is null', () => {
    render(
      <PartnerCard
        partner={{ ...theo, role: 'scenariste', location: null }}
        onProposer={() => {}}
      />,
    );
    expect(screen.getByText('Scénario')).toBeInTheDocument();
    expect(screen.queryByText('Auvergne-Rhône-Alpes')).not.toBeInTheDocument();
  });
});
