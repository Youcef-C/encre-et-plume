import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FundingGoalDto } from '@encre-et-plume/shared';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import { DetailsSidebar, SupportCard, FundingGoals } from '../components/oeuvre/Sidebar';
import ShareReportBox from '../components/oeuvre/ShareReportBox';

const goals: FundingGoalDto[] = [
  { id: 'g1', title: 'Impression papier', currentCents: 45000, targetCents: 60000, pct: 75 },
];

// The creative team moved from an aside card to the hero credits (WorkHero.test.tsx).

describe('DetailsSidebar (DR-3 FE-7)', () => {
  it('renders the type and the « Depuis » month + year (the rows the API carries)', () => {
    render(<DetailsSidebar format="Manga" publishedAt="2024-03-14T00:00:00.000Z" />);
    expect(screen.getByText('Détails')).toBeInTheDocument();
    expect(screen.getByText('Manga')).toBeInTheDocument();
    expect(screen.getByText('Mars 2024')).toBeInTheDocument();
  });

  it('omits « Depuis » when the work has no publish date', () => {
    render(<DetailsSidebar format="Roman" publishedAt={null} />);
    expect(screen.getByText('Roman')).toBeInTheDocument();
    expect(screen.queryByText('Depuis')).not.toBeInTheDocument();
  });
});

describe('SupportCard (DR-3 FE-7)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders the « Soutenir l\'œuvre » card with the « #soutenir » anchor the paywall links to', () => {
    const { container } = render(<SupportCard account={null} />);
    expect(screen.getByText("Soutenir l'œuvre")).toBeInTheDocument();
    expect(container.querySelector('#soutenir')).toBeInTheDocument();
  });

  it('anonymous clicking Soutenir redirects to /connexion', async () => {
    const user = userEvent.setup();
    render(<SupportCard account={null} />);
    await user.click(screen.getByRole('button', { name: '3 € / mois' }));
    expect(push).toHaveBeenCalledWith('/connexion');
  });
});

describe('ShareReportBox — « Avertissements » (DR-3 / DR-10)', () => {
  it('shows the « Contenu mature » warning when the work is mature (never blurred)', () => {
    render(<ShareReportBox workId="w1" account={null} mature />);
    expect(screen.getByText('Avertissements')).toBeInTheDocument();
    expect(screen.getByText('Contenu mature')).toBeInTheDocument();
  });

  it('shows no warning for all-ages content, only Partager / Signaler', () => {
    render(<ShareReportBox workId="w1" account={null} />);
    expect(screen.queryByText('Contenu mature')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Partager' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Signaler' })).toBeInTheDocument();
  });
});

describe('FundingGoals (DR-3 FE-7)', () => {
  it('renders a progress bar exposing value/max and the pct label', () => {
    render(<FundingGoals goals={goals} />);
    expect(screen.getByText('Impression papier')).toBeInTheDocument();
    expect(screen.getByText('75%')).toBeInTheDocument();
    const bar = screen.getByRole('progressbar');
    expect(bar).toHaveAttribute('aria-valuenow', '75');
    expect(bar).toHaveAttribute('aria-valuemax', '100');
    expect(screen.getByText('450 € / 600 € par mois')).toBeInTheDocument();
  });

  it('hides the card when there are no goals', () => {
    const { container } = render(<FundingGoals goals={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
