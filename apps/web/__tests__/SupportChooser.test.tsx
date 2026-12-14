import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, SupportTiersResponse } from '@encre-et-plume/shared';

const { push, session } = vi.hoisted(() => ({ push: vi.fn(), session: { account: null as AccountSummary | null } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock('../lib/session', () => ({ useSession: () => ({ account: session.account, loading: false }) }));
vi.mock('../lib/api', () => ({ getSupportTiers: vi.fn(), createSubscription: vi.fn() }));

import * as api from '../lib/api';
import SupportChooser from '../components/soutien/SupportChooser';

const WORK = { id: 'w1', slug: 'lame-de-fond', title: 'Lame de fond' };
const page = (over: Partial<SupportTiersResponse> = {}): SupportTiersResponse => ({
  scope: 'project',
  scopeId: 'w1',
  canEdit: false,
  mySubscription: null,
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

  beforeEach(() => {
    vi.clearAllMocks();
    session.account = null;
    vi.mocked(api.getSupportTiers).mockResolvedValue(page());
    Object.defineProperty(window, 'location', { configurable: true, value: { ...realLocation, assign } });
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
    // Not built here: « Soutien libre » is MR-3, the « 70 % va au groupe » line waits for MR-5/MR-6.
    expect(within(dialog).queryByText('Soutien libre')).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/70 %/)).not.toBeInTheDocument();
  });

  it('choosing and « Soutenir » starts the subscription and goes to the payment page', async () => {
    session.account = { id: 'acc-fan' } as AccountSummary;
    vi.mocked(api.createSubscription).mockResolvedValue({ subscription: {} as never, checkoutUrl: 'https://pay.example/cs_1' });
    const user = userEvent.setup();
    render(<SupportChooser work={WORK} onClose={onClose} />);
    await user.click(await screen.findByRole('button', { name: 'Marin, 3 € / mois' }));
    await user.click(screen.getByRole('button', { name: 'Soutenir' }));
    expect(api.createSubscription).toHaveBeenCalledWith({ scope: 'project', scopeId: 'w1', tierId: 't1' });
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://pay.example/cs_1'));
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
    await user.click(screen.getByRole('button', { name: 'Soutenir' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Un paiement est déjà en cours de confirmation pour ce soutien.');
  });

  it('already supporting: the current tier, no second subscription offered', async () => {
    vi.mocked(api.getSupportTiers).mockResolvedValue(page({ mySubscription: { id: 's1', tierId: 't2', status: 'active' } }));
    render(<SupportChooser work={WORK} onClose={onClose} />);
    expect(await screen.findByText(/Vous soutenez cette œuvre/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Soutenir' })).not.toBeInTheDocument();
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
});
