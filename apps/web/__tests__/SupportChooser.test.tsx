import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, SupportTiersResponse } from '@encre-et-plume/shared';

const { push, session } = vi.hoisted(() => ({ push: vi.fn(), session: { account: null as AccountSummary | null, loading: false } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock('../lib/session', () => ({ useSession: () => ({ account: session.account, loading: session.loading }) }));
vi.mock('../lib/api', () => ({ getSupportTiers: vi.fn(), createSubscription: vi.fn(), createDonation: vi.fn() }));

import * as api from '../lib/api';
import SupportChooser from '../components/soutien/SupportChooser';

const WORK = { id: 'w1', slug: 'lame-de-fond', title: 'Lame de fond' };
const page = (over: Partial<SupportTiersResponse> = {}): SupportTiersResponse => ({
  scope: 'project',
  scopeId: 'w1',
  canEdit: false,
  mySubscription: null,
  acceptsDonations: true,
  tiers: [
    { id: 't1', name: 'Marin', priceCents: 300, perks: ['Chapitres 7 jours avant', 'planches de travail'], popular: false, order: 0, subscriberCount: 4 },
    { id: 't2', name: 'Équipage', priceCents: 800, perks: ['Le salon privé'], popular: true, order: 1, subscriberCount: 2 },
  ],
  ...over,
});

describe('SupportChooser (MR-1, the redesign ŒUVRE « Bouton Soutenir » modal)', () => {
  const onClose = vi.fn();
  const assign = vi.fn();
  const realLocation = window.location;
  const PATH = '/oeuvre/lame-de-fond';

  beforeEach(() => {
    vi.clearAllMocks();
    session.account = null;
    session.loading = false;
    vi.mocked(api.getSupportTiers).mockResolvedValue(page());
    Object.defineProperty(window, 'location', { configurable: true, value: { ...realLocation, assign, pathname: PATH, search: '' } });
  });
  afterEach(() => Object.defineProperty(window, 'location', { configurable: true, value: realLocation }));

  it('replicates the drawn chooser: « Soutenir <titre> », one option per tier (« 3 € / mois » + name, a perk line), Annuler / Soutenir', async () => {
    render(<SupportChooser work={WORK} onClose={onClose} />);
    const dialog = screen.getByRole('dialog', { name: 'Soutenir Lame de fond' });
    const marin = await within(dialog).findByRole('button', { name: 'Marin, 3 € / mois' });
    expect(within(marin).getByText('3 € / mois')).toBeInTheDocument();
    expect(within(marin).getByText('Chapitres 7 jours avant, planches de travail.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Équipage, 8 € / mois, populaire' })).toHaveAttribute('aria-pressed', 'true'); // highlighted tier chosen by default
    expect(within(dialog).getByRole('button', { name: 'Annuler' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Soutenir' })).toBeInTheDocument();
    // MR-3: the drawn third option, « Soutien libre ».
    const libre = within(dialog).getByRole('button', { name: 'Soutien libre, une fois, du montant que vous voulez' });
    expect(within(libre).getByText('Une fois, du montant que vous voulez.')).toBeInTheDocument();
    expect(libre).toHaveAttribute('aria-pressed', 'false');
    // Not built here: the « 70 % va au groupe » line waits for MR-5/MR-6.
    expect(within(dialog).queryByText(/70 %/)).not.toBeInTheDocument();
  });

  it('choosing and « Soutenir » starts the subscription and goes to the payment page', async () => {
    session.account = { id: 'acc-fan' } as AccountSummary;
    vi.mocked(api.createSubscription).mockResolvedValue({ subscription: {} as never, checkoutUrl: 'https://pay.example/cs_1' });
    const user = userEvent.setup();
    render(<SupportChooser work={WORK} onClose={onClose} />);
    await user.click(await screen.findByRole('button', { name: 'Marin, 3 € / mois' }));
    // MR-7 fix round 1 (L221-28 13°): the waiver first; « Soutenir » waits for it.
    expect(screen.getByRole('button', { name: 'Soutenir' })).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: "Je demande l'accès immédiat et je renonce à mon droit de rétractation" }));
    await user.click(screen.getByRole('button', { name: 'Soutenir' }));
    expect(api.createSubscription).toHaveBeenCalledWith({ scope: 'project', scopeId: 'w1', tierId: 't1', withdrawalWaiver: true });
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://pay.example/cs_1'));
  });

  it('« Soutenir » before the session resolves is held (no redirect), and does nothing with no tier chosen', async () => {
    session.loading = true;
    const user = userEvent.setup();
    render(<SupportChooser work={WORK} onClose={onClose} />);
    await user.click(await screen.findByRole('button', { name: 'Marin, 3 € / mois' }));
    await user.click(screen.getByRole('button', { name: 'Soutenir' }));
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Soutenir' })).toHaveAttribute('aria-busy', 'true');
  });

  it('a visitor is sent to sign in first, back to the work afterwards', async () => {
    const user = userEvent.setup();
    render(<SupportChooser work={WORK} onClose={onClose} />);
    await screen.findByRole('button', { name: 'Marin, 3 € / mois' });
    await user.click(screen.getByRole('button', { name: 'Soutenir' }));
    expect(push).toHaveBeenCalledWith('/connexion?redirect=%2Foeuvre%2Flame-de-fond');
    expect(api.createSubscription).not.toHaveBeenCalled();
  });

  it('a payment error stays in the chooser', async () => {
    session.account = { id: 'acc-fan' } as AccountSummary;
    vi.mocked(api.createSubscription).mockRejectedValue({ statusCode: 409, message: 'Un paiement est déjà en cours de confirmation pour ce soutien.' });
    const user = userEvent.setup();
    render(<SupportChooser work={WORK} onClose={onClose} />);
    await screen.findByRole('button', { name: 'Marin, 3 € / mois' });
    await user.click(screen.getByRole('checkbox', { name: "Je demande l'accès immédiat et je renonce à mon droit de rétractation" }));
    await user.click(screen.getByRole('button', { name: 'Soutenir' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Un paiement est déjà en cours de confirmation pour ce soutien.');
  });

  it('already supporting: the current tier, no second subscription offered', async () => {
    vi.mocked(api.getSupportTiers).mockResolvedValue(page({ mySubscription: { id: 's1', tierId: 't2', status: 'active', access: true } }));
    render(<SupportChooser work={WORK} onClose={onClose} />);
    expect(await screen.findByText(/Vous soutenez cette œuvre/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /€ \/ mois/ })).not.toBeInTheDocument(); // no tier to pick (MR-3 « Soutien libre » stays)
    expect(screen.getByRole('link', { name: 'Gérer mon abonnement' })).toHaveAttribute('href', '/mes-abonnements');
  });

  it('MR-4: a cancelled subscription still running, or a failing one, holds the scope too (managed, not doubled)', async () => {
    for (const [status, access] of [['cancelled', true], ['active', false], ['past_due', false]] as const) {
      vi.mocked(api.getSupportTiers).mockResolvedValueOnce(page({ mySubscription: { id: 's1', tierId: 't2', status, access } }));
      const { unmount } = render(<SupportChooser work={WORK} onClose={onClose} />);
      expect(await screen.findByRole('link', { name: 'Gérer mon abonnement' })).toHaveAttribute('href', '/mes-abonnements');
      expect(screen.queryByRole('button', { name: /€ \/ mois/ })).not.toBeInTheDocument();
      // Access ended by a failed renewal: said so, never « Vous soutenez »; a renewal in flight is not « suspendu ».
      if (status === 'active') expect(screen.getByText(/Vous soutenez cette œuvre/)).toBeInTheDocument();
      if (status === 'past_due') {
        expect(screen.getByText("Le dernier paiement de votre abonnement n'est pas passé : l'accès est suspendu.")).toBeInTheDocument();
        expect(screen.queryByText(/Vous soutenez/)).not.toBeInTheDocument();
      }
      unmount();
    }
  });

  it('the owner gets the way to the tier editor instead', async () => {
    vi.mocked(api.getSupportTiers).mockResolvedValue(page({ canEdit: true }));
    render(<SupportChooser work={WORK} onClose={onClose} />);
    expect(await screen.findByRole('link', { name: 'Gérer les paliers' })).toHaveAttribute('href', '/soutenir/oeuvre/lame-de-fond');
    expect(screen.queryByRole('button', { name: 'Soutenir' })).not.toBeInTheDocument();
  });

  it('in the reader\'s « Plein écran », it opens INSIDE the fullscreen element (never hidden behind it)', async () => {
    const stage = document.createElement('div');
    document.body.appendChild(stage);
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => stage });
    try {
      render(<SupportChooser work={WORK} onClose={onClose} />);
      const dialog = screen.getByRole('dialog', { name: 'Soutenir Lame de fond' });
      expect(stage.contains(dialog)).toBe(true);
      expect(document.activeElement).toBe(dialog); // focus lands in the visible dialog
    } finally {
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => null });
      stage.remove();
    }
  });

  it('outside fullscreen it is portalled to <body>', () => {
    render(<SupportChooser work={WORK} onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: 'Soutenir Lame de fond' }).closest('body')).toBe(document.body);
  });

  it('empty and Annuler', async () => {
    vi.mocked(api.getSupportTiers).mockResolvedValue(page({ tiers: [] }));
    const user = userEvent.setup();
    render(<SupportChooser work={WORK} onClose={onClose} />);
    expect(await screen.findByText("Aucun palier proposé pour l'instant.")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(onClose).toHaveBeenCalled();
  });

  describe('MR-3 « Soutien libre » (a one-off donation)', () => {
    const LIBRE = 'Soutien libre, une fois, du montant que vous voulez';

    it('choosing it asks for an amount and an optional message; « Soutenir » opens the one-off payment page', async () => {
      session.account = { id: 'acc-fan' } as AccountSummary;
      vi.mocked(api.createDonation).mockResolvedValue({ donation: { id: 'd1', status: 'pending', amountCents: 2000 }, checkoutUrl: 'https://pay.example/cs_d' });
      const user = userEvent.setup();
      render(<SupportChooser work={WORK} onClose={onClose} />);
      expect(screen.queryByLabelText('Montant en euros')).not.toBeInTheDocument();
      await user.click(await screen.findByRole('button', { name: LIBRE }));
      expect(screen.getByRole('button', { name: LIBRE })).toHaveAttribute('aria-pressed', 'true');
      await user.type(screen.getByLabelText('Montant en euros'), '20');
      await user.type(screen.getByLabelText('Message (facultatif)'), 'La planche de la pluie est sublime !');
      expect(screen.getByLabelText('Message (facultatif)')).toHaveAttribute('maxLength', '500');
      await user.click(screen.getByRole('button', { name: 'Soutenir' }));
      expect(api.createDonation).toHaveBeenCalledWith({ scope: 'project', scopeId: 'w1', amountCents: 2000, message: 'La planche de la pluie est sublime !' });
      expect(api.createSubscription).not.toHaveBeenCalled();
      await waitFor(() => expect(assign).toHaveBeenCalledWith('https://pay.example/cs_d'));
    });

    it.each([
      ['', 'Indiquez un montant en euros.'],
      ['0', 'Le don minimum est de 1 €.'],
      ['12,50', 'Le don se fait en euros entiers.'],
      ['501', 'Le don ne peut pas dépasser 500 €.'],
    ])('validates the amount before any payment: « %s »', async (amount, message) => {
      session.account = { id: 'acc-fan' } as AccountSummary;
      const user = userEvent.setup();
      render(<SupportChooser work={WORK} onClose={onClose} />);
      await user.click(await screen.findByRole('button', { name: LIBRE }));
      if (amount) await user.type(screen.getByLabelText('Montant en euros'), amount);
      await user.click(screen.getByRole('button', { name: 'Soutenir' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(message);
      expect(api.createDonation).not.toHaveBeenCalled();
    });

    it('a visitor signs in first; a payment error stays in the chooser', async () => {
      const user = userEvent.setup();
      const { unmount } = render(<SupportChooser work={WORK} onClose={onClose} />);
      await user.click(await screen.findByRole('button', { name: LIBRE }));
      await user.type(screen.getByLabelText('Montant en euros'), '5');
      await user.click(screen.getByRole('button', { name: 'Soutenir' }));
      expect(push).toHaveBeenCalledWith('/connexion?redirect=%2Foeuvre%2Flame-de-fond');
      expect(api.createDonation).not.toHaveBeenCalled();
      unmount();

      session.account = { id: 'acc-fan' } as AccountSummary;
      vi.mocked(api.createDonation).mockRejectedValue({ statusCode: 502, message: "Le paiement n'a pas pu démarrer. Réessayez dans un instant." });
      render(<SupportChooser work={WORK} onClose={onClose} />);
      await user.click(await screen.findByRole('button', { name: LIBRE }));
      await user.type(screen.getByLabelText('Montant en euros'), '5');
      await user.click(screen.getByRole('button', { name: 'Soutenir' }));
      expect(await screen.findByRole('alert')).toHaveTextContent("Le paiement n'a pas pu démarrer. Réessayez dans un instant.");
    });

    it('an active supporter can still give once (it is chosen by default); with no tier at all it is the one option', async () => {
      vi.mocked(api.getSupportTiers).mockResolvedValueOnce(page({ mySubscription: { id: 's1', tierId: 't2', status: 'active', access: true } }));
      const { unmount } = render(<SupportChooser work={WORK} onClose={onClose} />);
      expect(await screen.findByText(/Vous soutenez cette œuvre/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: LIBRE })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByRole('button', { name: 'Soutenir' })).toBeInTheDocument();
      unmount();

      vi.mocked(api.getSupportTiers).mockResolvedValueOnce(page({ tiers: [] }));
      render(<SupportChooser work={WORK} onClose={onClose} />);
      expect(await screen.findByRole('button', { name: LIBRE })).toHaveAttribute('aria-pressed', 'true');
    });

    it('not offered to the owner, nor where nobody can receive it', async () => {
      vi.mocked(api.getSupportTiers).mockResolvedValueOnce(page({ canEdit: true }));
      const { unmount } = render(<SupportChooser work={WORK} onClose={onClose} />);
      await screen.findByRole('link', { name: 'Gérer les paliers' });
      expect(screen.queryByRole('button', { name: LIBRE })).not.toBeInTheDocument();
      unmount();

      vi.mocked(api.getSupportTiers).mockResolvedValueOnce(page({ acceptsDonations: false }));
      render(<SupportChooser work={WORK} onClose={onClose} />);
      await screen.findByRole('button', { name: 'Marin, 3 € / mois' });
      expect(screen.queryByRole('button', { name: LIBRE })).not.toBeInTheDocument();
    });
  });
});
