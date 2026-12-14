import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, SupportTiersResponse } from '@encre-et-plume/shared';

const { session } = vi.hoisted(() => ({ session: { account: null as AccountSummary | null, loading: false } }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock('../lib/session', () => ({ useSession: () => session }));
vi.mock('../lib/api', () => ({
  getSupportTiers: vi.fn(),
  createSupportTier: vi.fn(),
  updateSupportTier: vi.fn(),
  deleteSupportTier: vi.fn(),
  getFundingGoals: vi.fn(),
}));

import * as api from '../lib/api';
import MaPageClient from '../components/revenus/MaPageClient';

const tiers = (over: Partial<SupportTiersResponse> = {}): SupportTiersResponse =>
  ({
    scope: 'profile',
    scopeId: 'acc-me',
    canEdit: true,
    acceptsDonations: true,
    mySubscription: null,
    tiers: [
      { id: 't1', name: 'Soutien', priceCents: 300, perks: ['Le fil privé'], popular: false, order: 0, subscriberCount: 4 },
      { id: 't2', name: 'Atelier', priceCents: 800, perks: ['Le croquis du mois'], popular: true, order: 1, subscriberCount: 9 },
    ],
    ...over,
  }) as SupportTiersResponse;

describe('« Revenus » › « Ma page de soutien » (MR-5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    session.account = { id: 'acc-me', displayName: 'Yuki Moreau', slug: 'yuki' } as AccountSummary;
    vi.mocked(api.getSupportTiers).mockResolvedValue(tiers());
    vi.mocked(api.getFundingGoals).mockResolvedValue({ goals: [], canEdit: true } as never);
  });

  it('my page\'s tiers with the owner controls, its goals, and the public preview', async () => {
    render(<MaPageClient />);
    expect(api.getSupportTiers).toHaveBeenCalledWith('profile', 'acc-me');
    expect(api.getFundingGoals).toHaveBeenCalledWith('profile', 'acc-me');
    expect(screen.getByText(/Ces paliers et objectifs s'affichent quand une personne soutient/)).toHaveTextContent('Yuki Moreau');
    expect(screen.getByRole('link', { name: 'Aperçu page publique' })).toHaveAttribute('href', '/soutenir/profil/yuki');
    const section = screen.getByRole('region', { name: /Mes paliers/ });
    expect(await within(section).findByRole('article', { name: 'Soutien' })).toBeInTheDocument();
    expect(within(section).getByRole('button', { name: /Modifier.*Atelier|Atelier.*Modifier/ })).toBeInTheDocument();
    expect(await screen.findByText('Aucun objectif défini')).toBeInTheDocument();
  });

  it('« Ajouter un palier » creates a tier on my page', async () => {
    vi.mocked(api.createSupportTier).mockResolvedValue(tiers());
    const user = userEvent.setup();
    render(<MaPageClient />);
    await user.click(await screen.findByRole('button', { name: 'Ajouter un palier' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Nom/), 'Mécène');
    await user.type(within(dialog).getByLabelText(/Prix/), '15');
    await user.type(within(dialog).getByLabelText(/Récompenses/), 'Une petite commande chaque mois');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(api.createSupportTier).toHaveBeenCalledWith(expect.objectContaining({ scope: 'profile', scopeId: 'acc-me', name: 'Mécène', priceCents: 1500 }));
  });

  it('no tier yet: says so, the add button stays', async () => {
    vi.mocked(api.getSupportTiers).mockResolvedValue(tiers({ tiers: [] }));
    render(<MaPageClient />);
    expect(await screen.findByText("Aucun palier pour l'instant")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ajouter un palier' })).toBeInTheDocument();
  });
});
