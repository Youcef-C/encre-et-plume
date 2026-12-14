import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, SupportTiersResponse, SupportTierDto } from '@encre-et-plume/shared';

const { push, session } = vi.hoisted(() => ({
  push: vi.fn(),
  session: { account: null as AccountSummary | null },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, back: vi.fn() }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock('../lib/session', () => ({ useSession: () => ({ account: session.account, loading: false }) }));
vi.mock('../lib/api', () => ({
  getWork: vi.fn(),
  getProfile: vi.fn(),
  getSupportTiers: vi.fn(),
  createSubscription: vi.fn(),
  createSupportTier: vi.fn(),
  updateSupportTier: vi.fn(),
  deleteSupportTier: vi.fn(),
  getFundingGoals: vi.fn().mockResolvedValue({ scope: 'project', scopeId: 'work-1', canEdit: false, goals: [] }),
}));

import * as api from '../lib/api';
import SupportPageClient from '../components/soutien/SupportPageClient';

const tier = (id: string, name: string, priceCents: number, extra: Partial<SupportTierDto> = {}): SupportTierDto => ({
  id,
  name,
  priceCents,
  perks: [`Récompense ${name}`],
  popular: false,
  order: 0,
  subscriberCount: 0,
  ...extra,
});

const TIERS: SupportTierDto[] = [
  tier('t1', 'Lecture', 300, { subscriberCount: 41, perks: ['Les chapitres 48 h avant tout le monde', "Le fil d'actualité réservé"] }),
  tier('t3', 'Mécène', 1200, { popular: true, subscriberCount: 15 }),
];

const page = (over: Partial<SupportTiersResponse> = {}): SupportTiersResponse => ({
  scope: 'project',
  scopeId: 'work-1',
  canEdit: false,
  mySubscription: null,
  tiers: TIERS,
  ...over,
});

const fan = { id: 'acc-fan', displayName: 'Théo Lambert', slug: 'theo' } as AccountSummary;

describe('SupportPageClient (MR-1 « Paliers & récompenses »)', () => {
  const assign = vi.fn();
  const realLocation = window.location;

  beforeEach(() => {
    vi.clearAllMocks();
    session.account = null;
    vi.mocked(api.getWork).mockResolvedValue({ id: 'work-1', title: 'Lames de Brume' } as never);
    vi.mocked(api.getProfile).mockResolvedValue({ userId: 'acc-yuki', displayName: 'Yuki Moreau' } as never);
    vi.mocked(api.getSupportTiers).mockResolvedValue(page());
    Object.defineProperty(window, 'location', { configurable: true, value: { ...realLocation, assign } });
  });
  afterEach(() => {
    Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
  });

  it('names the scope in the header: the work title (project scope)', async () => {
    render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Lames de Brume' })).toBeInTheDocument();
    expect(api.getSupportTiers).toHaveBeenCalledWith('project', 'work-1');
  });

  it('…or the creator name (profile scope)', async () => {
    render(<SupportPageClient scope="profil" slug="yuki-moreau" />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Yuki Moreau' })).toBeInTheDocument();
    expect(api.getSupportTiers).toHaveBeenCalledWith('profile', 'acc-yuki');
  });

  it('lists tier cards: name, monthly price, subscriber count, the POPULAIRE badge and the perks as a real list', async () => {
    render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
    expect(await screen.findByRole('heading', { name: 'Paliers & récompenses' })).toBeInTheDocument();
    const lecture = screen.getByRole('article', { name: 'Lecture' });
    expect(within(lecture).getByText('3 €')).toBeInTheDocument();
    expect(within(lecture).getByText('41 soutiens')).toBeInTheDocument();
    const perks = within(lecture).getByRole('list', { name: 'Récompenses du palier Lecture' });
    expect(within(perks).getAllByRole('listitem')).toHaveLength(2);
    expect(within(lecture).queryByText('POPULAIRE')).not.toBeInTheDocument();
    expect(within(screen.getByRole('article', { name: 'Mécène' })).getByText('POPULAIRE')).toBeInTheDocument();
  });

  it('empty state', async () => {
    vi.mocked(api.getSupportTiers).mockResolvedValue(page({ tiers: [] }));
    render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
    expect(await screen.findByText("Aucun palier proposé pour l'instant.")).toBeInTheDocument();
  });

  it('tier cards are keyboard-selectable, the choice announces price and POPULAIRE', async () => {
    const user = userEvent.setup();
    render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
    const choose = await screen.findByRole('button', { name: 'Choisir le palier Mécène, 12 € par mois, populaire' });
    choose.focus();
    await user.keyboard('{Enter}');
    expect(choose).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: "S'abonner" })).toBeInTheDocument();
  });

  it('a visitor is sent to sign in before any payment', async () => {
    const user = userEvent.setup();
    render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
    await user.click(await screen.findByRole('button', { name: /Choisir le palier Lecture/ }));
    await user.click(screen.getByRole('button', { name: "S'abonner" }));
    expect(push).toHaveBeenCalledWith('/connexion?redirect=%2Fsoutenir%2Foeuvre%2Flames-de-brume');
    expect(api.createSubscription).not.toHaveBeenCalled();
  });

  it('select → confirm → the provider\'s payment page', async () => {
    session.account = fan;
    vi.mocked(api.createSubscription).mockResolvedValue({
      subscription: {} as never,
      checkoutUrl: 'http://localhost:3000/soutenir/paiement-simule?session=sub-1',
    });
    const user = userEvent.setup();
    render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
    await user.click(await screen.findByRole('button', { name: /Choisir le palier Mécène/ }));
    await user.click(screen.getByRole('button', { name: "S'abonner" }));

    const dialog = screen.getByRole('dialog', { name: 'Confirmer votre soutien' });
    expect(within(dialog).getByText(/Mécène/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Continuer vers le paiement' }));

    expect(api.createSubscription).toHaveBeenCalledWith({ scope: 'project', scopeId: 'work-1', tierId: 't3' });
    await waitFor(() => expect(assign).toHaveBeenCalledWith('http://localhost:3000/soutenir/paiement-simule?session=sub-1'));
  });

  it('payment error: the dialog shows the server message', async () => {
    session.account = fan;
    vi.mocked(api.createSubscription).mockRejectedValue({ statusCode: 409, message: 'Vous soutenez déjà avec un abonnement actif.' });
    const user = userEvent.setup();
    render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
    await user.click(await screen.findByRole('button', { name: /Choisir le palier Mécène/ }));
    await user.click(screen.getByRole('button', { name: "S'abonner" }));
    await user.click(screen.getByRole('button', { name: 'Continuer vers le paiement' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Vous soutenez déjà avec un abonnement actif.');
    expect(assign).not.toHaveBeenCalled();
  });

  it('payment cancelled: a banner, nothing charged', async () => {
    render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" paiement="annule" />);
    expect(await screen.findByText("Paiement annulé : aucun montant n'a été prélevé.")).toBeInTheDocument();
  });

  it('already subscribed: shows the current tier, no second subscription offered', async () => {
    session.account = fan;
    vi.mocked(api.getSupportTiers).mockResolvedValue(page({ mySubscription: { id: 's1', tierId: 't3', status: 'active' } }));
    render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
    expect(await screen.findByText(/Vous soutenez Lames de Brume/)).toBeInTheDocument();
    expect(within(screen.getByRole('article', { name: 'Mécène' })).getByText('Votre palier')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Choisir le palier/ })).not.toBeInTheDocument();
  });

  it('payment success: thanks + the granted perks once the payment is confirmed', async () => {
    session.account = fan;
    vi.mocked(api.getSupportTiers)
      .mockResolvedValueOnce(page({ mySubscription: { id: 's1', tierId: 't3', status: 'pending' } }))
      .mockResolvedValue(page({ mySubscription: { id: 's1', tierId: 't3', status: 'active' } }));
    render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" paiement="ok" pollMs={1} />);
    expect(await screen.findByText('Merci pour votre soutien !')).toBeInTheDocument();
    const perks = screen.getByRole('list', { name: 'Vos récompenses' });
    expect(within(perks).getByText('Récompense Mécène')).toBeInTheDocument();
  });

  describe('owner tier editor', () => {
    beforeEach(() => {
      session.account = { ...fan, id: 'acc-owner' };
      vi.mocked(api.getSupportTiers).mockResolvedValue(page({ canEdit: true }));
    });

    it('the owner manages tiers instead of subscribing', async () => {
      render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
      expect(await screen.findByRole('button', { name: 'Ajouter un palier' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Modifier le palier Mécène' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Choisir le palier/ })).not.toBeInTheDocument();
    });

    it('adds a tier: name, a whole-euro price (validated > 0), one perk per line, popular', async () => {
      vi.mocked(api.createSupportTier).mockResolvedValue(page({ canEdit: true }));
      const user = userEvent.setup();
      render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
      await user.click(await screen.findByRole('button', { name: 'Ajouter un palier' }));
      const dialog = screen.getByRole('dialog', { name: 'Nouveau palier' });
      await user.type(within(dialog).getByLabelText('Nom du palier'), 'Atelier');
      await user.type(within(dialog).getByLabelText('Prix (€ par mois)'), '0');
      await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
      expect(within(dialog).getByRole('alert')).toHaveTextContent('Le prix doit être supérieur à 0 €.');
      expect(api.createSupportTier).not.toHaveBeenCalled();

      await user.clear(within(dialog).getByLabelText('Prix (€ par mois)'));
      await user.type(within(dialog).getByLabelText('Prix (€ par mois)'), '25,5');
      await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
      expect(within(dialog).getByRole('alert')).toHaveTextContent('Le prix se fixe en euros entiers.');

      await user.clear(within(dialog).getByLabelText('Prix (€ par mois)'));
      await user.type(within(dialog).getByLabelText('Prix (€ par mois)'), '25');
      await user.type(within(dialog).getByLabelText('Récompenses (une par ligne)'), 'Un croquis{Enter}Les lives');
      await user.click(within(dialog).getByLabelText('Palier populaire'));
      await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
      expect(api.createSupportTier).toHaveBeenCalledWith({
        scope: 'project',
        scopeId: 'work-1',
        name: 'Atelier',
        priceCents: 2500,
        perks: ['Un croquis', 'Les lives'],
        popular: true,
      });
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('reorders a tier', async () => {
      vi.mocked(api.updateSupportTier).mockResolvedValue(page({ canEdit: true }));
      const user = userEvent.setup();
      render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
      await user.click(await screen.findByRole('button', { name: 'Monter le palier Mécène' }));
      expect(api.updateSupportTier).toHaveBeenCalledWith('t3', { order: 0 });
    });

    it('deletes in two steps, warning about existing subscribers', async () => {
      vi.mocked(api.deleteSupportTier).mockResolvedValue(page({ canEdit: true, tiers: [TIERS[0]] }));
      const user = userEvent.setup();
      render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
      const card = await screen.findByRole('article', { name: 'Mécène' });
      await user.click(within(card).getByRole('button', { name: 'Supprimer' }));
      expect(api.deleteSupportTier).not.toHaveBeenCalled();
      expect(within(card).getByText(/15 personnes abonnées gardent leur abonnement/)).toBeInTheDocument();
      await user.click(within(card).getByRole('button', { name: 'Supprimer le palier' }));
      expect(api.deleteSupportTier).toHaveBeenCalledWith('t3');
      await waitFor(() => expect(screen.queryByRole('article', { name: 'Mécène' })).not.toBeInTheDocument());
    });
  });
});
