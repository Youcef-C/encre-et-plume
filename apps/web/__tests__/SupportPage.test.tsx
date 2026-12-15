import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, SupportTiersResponse, SupportTierDto } from '@encre-et-plume/shared';

const { push, session } = vi.hoisted(() => ({
  push: vi.fn(),
  session: { account: null as AccountSummary | null, loading: false },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, back: vi.fn() }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock('../lib/session', () => ({ useSession: () => ({ account: session.account, loading: session.loading }) }));
vi.mock('../lib/api', () => ({
  getWork: vi.fn(),
  getProfile: vi.fn(),
  getSupportTiers: vi.fn(),
  createSubscription: vi.fn(),
  createDonation: vi.fn(),
  createSupportTier: vi.fn(),
  updateSupportTier: vi.fn(),
  deleteSupportTier: vi.fn(),
  getFundingGoals: vi.fn().mockResolvedValue({ scope: 'project', scopeId: 'work-1', canEdit: false, goals: [] }),
  getSubscribers: vi.fn().mockResolvedValue({ counts: { all: 0, new: 0, patrons: 0, at_risk: 0 }, totals: { recurring: 0, withAccess: 0 }, items: [], nextCursor: null }),
  getSubscriberMetrics: vi.fn().mockResolvedValue({ total: 0, tiers: [], retentionRate: null, churnRate: null, periodDays: 30 }),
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
  acceptsDonations: true,
  tiers: TIERS,
  ...over,
});

const fan = { id: 'acc-fan', displayName: 'Théo Lambert', slug: 'theo' } as AccountSummary;

describe('SupportPageClient (MR-1 « Paliers & récompenses »)', () => {
  const assign = vi.fn();
  const realLocation = window.location;
  const PATH = '/soutenir/oeuvre/lames-de-brume';

  beforeEach(() => {
    vi.clearAllMocks();
    session.account = null;
    session.loading = false;
    vi.mocked(api.getWork).mockResolvedValue({ id: 'work-1', title: 'Lames de Brume' } as never);
    vi.mocked(api.getProfile).mockResolvedValue({ userId: 'acc-yuki', displayName: 'Yuki Moreau' } as never);
    vi.mocked(api.getSupportTiers).mockResolvedValue(page());
    Object.defineProperty(window, 'location', { configurable: true, value: { ...realLocation, assign, pathname: PATH, search: '' } });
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
    // MR-7 fix round 1 (L221-28 13°): the express request and waiver come before the payment page.
    expect(within(dialog).getByRole('button', { name: 'Continuer vers le paiement' })).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox', { name: "Je demande l'accès immédiat et je renonce à mon droit de rétractation" }));
    await user.click(within(dialog).getByRole('button', { name: 'Continuer vers le paiement' }));

    expect(api.createSubscription).toHaveBeenCalledWith({ scope: 'project', scopeId: 'work-1', tierId: 't3', withdrawalWaiver: true });
    await waitFor(() => expect(assign).toHaveBeenCalledWith('http://localhost:3000/soutenir/paiement-simule?session=sub-1'));
  });

  it('payment error: the dialog shows the server message', async () => {
    session.account = fan;
    vi.mocked(api.createSubscription).mockRejectedValue({ statusCode: 409, message: 'Vous soutenez déjà avec un abonnement actif.' });
    const user = userEvent.setup();
    render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
    await user.click(await screen.findByRole('button', { name: /Choisir le palier Mécène/ }));
    await user.click(screen.getByRole('button', { name: "S'abonner" }));
    await user.click(screen.getByRole('checkbox', { name: "Je demande l'accès immédiat et je renonce à mon droit de rétractation" }));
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
    vi.mocked(api.getSupportTiers).mockResolvedValue(page({ mySubscription: { id: 's1', tierId: 't3', status: 'active', access: true } }));
    render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
    expect(await screen.findByText(/Vous soutenez Lames de Brume/)).toBeInTheDocument();
    expect(within(screen.getByRole('article', { name: 'Mécène' })).getByText('Votre palier')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Choisir le palier/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Gérer mon abonnement' })).toHaveAttribute('href', '/mes-abonnements');
  });

  it('MR-4: a cancelled subscription still running (or a failing one) holds the scope: no second subscription, « Gérer »', async () => {
    session.account = fan;
    vi.mocked(api.getSupportTiers).mockResolvedValue(page({ mySubscription: { id: 's1', tierId: 't3', status: 'cancelled', access: true } }));
    const { unmount } = render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
    expect(await screen.findByRole('link', { name: 'Gérer mon abonnement' })).toHaveAttribute('href', '/mes-abonnements');
    expect(screen.queryByRole('button', { name: /Choisir le palier/ })).not.toBeInTheDocument();
    // The roster is the owner's only.
    expect(screen.queryByRole('heading', { name: 'Abonnements du projet' })).not.toBeInTheDocument();
    expect(api.getSubscribers).not.toHaveBeenCalled();
    unmount();

    // A renewal in flight (active, access momentarily over): still « Vous soutenez », never « suspendu ».
    vi.mocked(api.getSupportTiers).mockResolvedValue(page({ mySubscription: { id: 's1', tierId: 't3', status: 'active', access: false } }));
    const gap = render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
    expect(await screen.findByText(/Vous soutenez Lames de Brume/)).toBeInTheDocument();
    expect(screen.queryByText(/n'est pas passé/)).not.toBeInTheDocument();
    gap.unmount();

    // A failing one past its paid period: no « Vous soutenez » once access has ended.
    vi.mocked(api.getSupportTiers).mockResolvedValue(page({ mySubscription: { id: 's1', tierId: 't3', status: 'past_due', access: false } }));
    render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
    expect(await screen.findByText("Le dernier paiement de votre abonnement n'est pas passé : l'accès est suspendu.")).toBeInTheDocument();
    expect(screen.queryByText(/Vous soutenez/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Gérer mon abonnement' })).toBeInTheDocument();
  });

  it('payment success: thanks + the granted perks once the payment is confirmed', async () => {
    session.account = fan;
    vi.mocked(api.getSupportTiers)
      .mockResolvedValueOnce(page({ mySubscription: { id: 's1', tierId: 't3', status: 'pending', access: false } }))
      .mockResolvedValue(page({ mySubscription: { id: 's1', tierId: 't3', status: 'active', access: true } }));
    render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" paiement="ok" pollMs={1} />);
    expect(await screen.findByText('Merci pour votre soutien !')).toBeInTheDocument();
    const perks = screen.getByRole('list', { name: 'Vos récompenses' });
    expect(within(perks).getByText('Récompense Mécène')).toBeInTheDocument();
  });

  describe('MR-3 « Soutien libre » (a one-off donation)', () => {
    it('a creator\'s page offers it: amount + optional message → the one-off payment page, returning with ?don=', async () => {
      session.account = fan;
      vi.mocked(api.getSupportTiers).mockResolvedValue(page({ scope: 'profile', scopeId: 'acc-yuki' }));
      vi.mocked(api.createDonation).mockResolvedValue({ donation: { id: 'd1', status: 'pending', amountCents: 1500 }, checkoutUrl: 'https://pay.example/cs_d' });
      const user = userEvent.setup();
      render(<SupportPageClient scope="profil" slug="yuki-moreau" />);
      const section = await screen.findByRole('region', { name: 'Soutien libre' });
      expect(within(section).getByText('une fois, du montant que vous voulez')).toBeInTheDocument();
      await user.type(within(section).getByLabelText('Montant en euros'), '15');
      await user.type(within(section).getByLabelText('Message (facultatif)'), 'Merci pour les timelapses');
      await user.click(within(section).getByRole('button', { name: 'Faire un don' }));
      expect(api.createDonation).toHaveBeenCalledWith({ scope: 'profile', scopeId: 'acc-yuki', amountCents: 1500, message: 'Merci pour les timelapses' });
      await waitFor(() => expect(assign).toHaveBeenCalledWith('https://pay.example/cs_d'));
    });

    it('a « Faire un don » click before the session resolves is held, not redirected', async () => {
      session.loading = true;
      const user = userEvent.setup();
      render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
      const section = await screen.findByRole('region', { name: 'Soutien libre' });
      await user.type(within(section).getByLabelText('Montant en euros'), '5');
      await user.click(within(section).getByRole('button', { name: 'Faire un don' }));
      expect(push).not.toHaveBeenCalled();
    });

    it('validation and payment errors show in the section; a visitor signs in first', async () => {
      const user = userEvent.setup();
      const { unmount } = render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
      const section = await screen.findByRole('region', { name: 'Soutien libre' });
      await user.type(within(section).getByLabelText('Montant en euros'), '5');
      await user.click(within(section).getByRole('button', { name: 'Faire un don' }));
      expect(push).toHaveBeenCalledWith('/connexion?redirect=%2Fsoutenir%2Foeuvre%2Flames-de-brume');
      unmount();

      session.account = fan;
      vi.mocked(api.createDonation).mockRejectedValue({ statusCode: 502, message: "Le paiement n'a pas pu démarrer. Réessayez dans un instant." });
      render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
      const again = await screen.findByRole('region', { name: 'Soutien libre' });
      await user.type(within(again).getByLabelText('Montant en euros'), '600');
      await user.click(within(again).getByRole('button', { name: 'Faire un don' }));
      expect(within(again).getByRole('alert')).toHaveTextContent('Le don ne peut pas dépasser 500 €.');
      expect(within(again).getByLabelText('Montant en euros')).toHaveAttribute('aria-invalid', 'true');
      expect(api.createDonation).not.toHaveBeenCalled();
      await user.clear(within(again).getByLabelText('Montant en euros'));
      await user.type(within(again).getByLabelText('Montant en euros'), '6');
      await user.click(within(again).getByRole('button', { name: 'Faire un don' }));
      expect(await within(again).findByRole('alert')).toHaveTextContent("Le paiement n'a pas pu démarrer. Réessayez dans un instant.");
      // A payment error is not the amount's fault: the field is not flagged invalid.
      expect(within(again).getByLabelText('Montant en euros')).not.toHaveAttribute('aria-invalid');
      expect(assign).not.toHaveBeenCalled();
    });

    it('not offered to the owner, nor where nobody can receive it', async () => {
      vi.mocked(api.getSupportTiers).mockResolvedValueOnce(page({ canEdit: true }));
      const { unmount } = render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
      await screen.findByRole('heading', { name: 'Paliers & récompenses' });
      expect(screen.queryByRole('region', { name: 'Soutien libre' })).not.toBeInTheDocument();
      unmount();
      vi.mocked(api.getSupportTiers).mockResolvedValueOnce(page({ acceptsDonations: false }));
      render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
      await screen.findByRole('heading', { name: 'Paliers & récompenses' });
      expect(screen.queryByRole('region', { name: 'Soutien libre' })).not.toBeInTheDocument();
    });

    it('back from the payment page: thanks on success, nothing charged on cancel', async () => {
      const { unmount } = render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" don="ok" />);
      expect(await screen.findByText('Merci pour votre don !')).toBeInTheDocument();
      // A delayed method (bank transfer, SEPA) is taken into account, not yet accepted.
      expect(screen.getByText('Votre paiement a bien été pris en compte.')).toBeInTheDocument();
      unmount();
      render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" don="annule" />);
      expect(await screen.findByText("Paiement annulé : aucun montant n'a été prélevé.")).toBeInTheDocument();
    });
  });

  describe('owner tier editor', () => {
    beforeEach(() => {
      session.account = { ...fan, id: 'acc-owner' };
      vi.mocked(api.getSupportTiers).mockResolvedValue(page({ canEdit: true }));
    });

    it('MR-4: the owner sees the roster of the scope below the tiers', async () => {
      render(<SupportPageClient scope="oeuvre" slug="lames-de-brume" />);
      expect(await screen.findByRole('heading', { name: 'Abonnements du projet' })).toBeInTheDocument();
      await waitFor(() => expect(api.getSubscribers).toHaveBeenCalledWith('project', 'work-1', 'all'));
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
