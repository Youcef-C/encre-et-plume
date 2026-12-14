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
vi.mock('../lib/api', () => ({ getSupportTiers: vi.fn(), createSubscription: vi.fn() }));
vi.mock('../lib/session', () => ({ useSession: () => ({ account: null, loading: false }) }));
import * as api from '../lib/api';

import { DetailsSidebar, SupportCard, FundingGoals } from '../components/oeuvre/Sidebar';
import ShareReportBox from '../components/oeuvre/ShareReportBox';

const goals: FundingGoalDto[] = [
  { id: 'g1', title: 'Impression papier', description: '', currentCents: 45000, targetCents: 60000, pct: 75 },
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

describe('SupportCard (DR-3 FE-7, MR-1)', () => {
  beforeEach(() => vi.clearAllMocks());

  const tiersPage = (prices: number[]) => ({
    scope: 'project' as const,
    scopeId: 'w1',
    canEdit: false,
    mySubscription: null,
    acceptsDonations: true,
    tiers: prices.map((priceCents, i) => ({ id: `t${i}`, name: `P${i}`, priceCents, perks: [], popular: false, order: i, subscriberCount: 0 })),
  });

  const WORK = { id: 'w1', slug: 'lames-de-brume', title: 'Lames de Brume' };

  it('renders the « Soutenir l\'œuvre » card with the « #soutenir » anchor', () => {
    vi.mocked(api.getSupportTiers).mockResolvedValue(tiersPage([]));
    const { container } = render(<SupportCard work={WORK} />);
    expect(screen.getByText("Soutenir l'œuvre")).toBeInTheDocument();
    expect(container.querySelector('#soutenir')).toBeInTheDocument();
  });

  it('its button is labelled with the cheapest real tier and opens the drawn « Soutenir » chooser', async () => {
    vi.mocked(api.getSupportTiers).mockResolvedValue(tiersPage([1200, 300, 600]));
    const user = userEvent.setup();
    render(<SupportCard work={WORK} />);
    await user.click(await screen.findByRole('button', { name: '3 € / mois' }));
    expect(await screen.findByRole('dialog', { name: 'Soutenir Lames de Brume' })).toBeInTheDocument();
    expect(api.getSupportTiers).toHaveBeenCalledWith('project', 'w1');
  });

  it('no tier (or the lookup failing) still opens the chooser, labelled « Soutenir »', async () => {
    vi.mocked(api.getSupportTiers).mockRejectedValue(new Error('down'));
    const user = userEvent.setup();
    render(<SupportCard work={WORK} />);
    await user.click(await screen.findByRole('button', { name: 'Soutenir' }));
    expect(await screen.findByRole('dialog', { name: 'Soutenir Lames de Brume' })).toBeInTheDocument();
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
