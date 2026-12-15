import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, MySubscriptionItem, MySubscriptionsResponse, SupportTiersResponse } from '@encre-et-plume/shared';

const { session } = vi.hoisted(() => ({ session: { account: null as AccountSummary | null, loading: false } }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('../lib/session', () => ({ useSession: () => session }));
vi.mock('../lib/api', () => ({
  getMySubscriptions: vi.fn(),
  cancelSubscription: vi.fn(),
  resumeSubscription: vi.fn(),
  changeSubscriptionTier: vi.fn(),
  previewTierChange: vi.fn(),
  getSupportTiers: vi.fn(),
}));

import * as api from '../lib/api';
import MesAbonnementsClient from '../components/abonnements/MesAbonnementsClient';

const DAY = 24 * 3600 * 1000;
const inDays = (n: number) => new Date(Date.now() + n * DAY).toISOString();
const frDate = (iso: string) => new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso));

const sub = (over: Partial<MySubscriptionItem> = {}): MySubscriptionItem => ({
  id: 'sub-1',
  scope: 'project',
  scopeId: 'work-1',
  scopeTitle: 'Lames de Brume',
  scopePath: '/soutenir/oeuvre/lames-de-brume',
  tier: { id: 't2', name: 'Apprentissage', priceCents: 600 },
  nextTier: null,
  avatar: null,
  status: 'active',
  startedAt: '2026-10-01T12:00:00.000Z',
  currentPeriodEnd: inDays(15),
  cancelledAt: null,
  ...over,
});
const res = (items: MySubscriptionItem[], nextCursor: string | null = null): MySubscriptionsResponse => ({ items, nextCursor });

const TIERS: SupportTiersResponse = {
  scope: 'project',
  scopeId: 'work-1',
  canEdit: false,
  mySubscription: { id: 'sub-1', tierId: 't2', status: 'active', access: true },
  acceptsDonations: true,
  tiers: [
    { id: 't1', name: 'Lecture', priceCents: 300, perks: ['Les chapitres 48 h avant'], popular: false, order: 0, subscriberCount: 41 },
    { id: 't2', name: 'Apprentissage', priceCents: 600, perks: ['Les storyboards'], popular: false, order: 1, subscriberCount: 26 },
    { id: 't3', name: 'Mécène', priceCents: 1200, perks: ['Votre nom au générique'], popular: true, order: 2, subscriberCount: 15 },
  ],
};

describe('MesAbonnementsClient (MR-4 « Mes abonnements »)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    session.account = { id: 'acc-fan', displayName: 'Théo Lambert', slug: 'theo' } as AccountSummary;
    vi.mocked(api.getMySubscriptions).mockResolvedValue(res([sub()]));
    vi.mocked(api.getSupportTiers).mockResolvedValue(TIERS);
  });

  it('lists each subscription: what it supports (a link), tier, € / mois, since when, and when it renews', async () => {
    render(<MesAbonnementsClient />);
    expect(screen.getByRole('heading', { level: 1, name: 'Mes abonnements' })).toBeInTheDocument();
    const row = await screen.findByRole('listitem', { name: 'Lames de Brume' });
    expect(within(row).getByRole('link', { name: 'Lames de Brume' })).toHaveAttribute('href', '/soutenir/oeuvre/lames-de-brume');
    expect(within(row).getByText('Apprentissage')).toBeInTheDocument();
    expect(within(row).getByText('6 € / mois')).toBeInTheDocument();
    expect(within(row).getByText('Depuis le 1 octobre 2026')).toBeInTheDocument();
    expect(within(row).getByText(`Prochain prélèvement le ${frDate(inDays(15))}`)).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Changer de palier' })).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: "Annuler l'abonnement" })).toHaveClass('ep-btn-danger-outline');
  });

  it('cancel: a confirmation says access and perks run until the period end, nothing refunded; then the cancelled state', async () => {
    const end = inDays(15);
    vi.mocked(api.getMySubscriptions).mockResolvedValue(res([sub({ currentPeriodEnd: end })]));
    vi.mocked(api.cancelSubscription).mockResolvedValue(sub({ status: 'cancelled', cancelledAt: new Date().toISOString(), currentPeriodEnd: end }));
    const user = userEvent.setup();
    render(<MesAbonnementsClient />);
    const row = await screen.findByRole('listitem', { name: 'Lames de Brume' });
    await user.click(within(row).getByRole('button', { name: "Annuler l'abonnement" }));

    const dialog = screen.getByRole('dialog', { name: "Annuler l'abonnement" });
    expect(dialog).toHaveTextContent(`Vos récompenses et l'accès aux chapitres réservés restent actifs jusqu'au ${frDate(end)}.`);
    expect(dialog).toHaveTextContent("Aucun nouveau prélèvement ne sera fait, et rien n'est remboursé.");
    expect(within(dialog).getByRole('button', { name: 'Garder mon abonnement' })).toHaveClass('ep-btn-secondary');
    await user.click(within(dialog).getByRole('button', { name: "Confirmer l'annulation" }));

    expect(api.cancelSubscription).toHaveBeenCalledWith('sub-1');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(row).getByText('Annulé')).toBeInTheDocument();
    expect(within(row).getByText(`Accès jusqu'au ${frDate(end)}, sans nouveau prélèvement`)).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: "Reprendre l'abonnement" })).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: "Annuler l'abonnement" })).not.toBeInTheDocument();
  });

  it('a cancel the server refuses stays in the dialog with its reason', async () => {
    vi.mocked(api.cancelSubscription).mockRejectedValue({ statusCode: 502, message: 'Le prestataire de paiement ne répond pas. Réessayez dans un instant.' });
    const user = userEvent.setup();
    render(<MesAbonnementsClient />);
    await user.click(await screen.findByRole('button', { name: "Annuler l'abonnement" }));
    const dialog = screen.getByRole('dialog', { name: "Annuler l'abonnement" });
    await user.click(within(dialog).getByRole('button', { name: "Confirmer l'annulation" }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Le prestataire de paiement ne répond pas. Réessayez dans un instant.');
  });

  it('resume: a cancelled subscription whose access still runs renews again', async () => {
    vi.mocked(api.getMySubscriptions).mockResolvedValue(res([sub({ status: 'cancelled', cancelledAt: inDays(-2) })]));
    vi.mocked(api.resumeSubscription).mockResolvedValue(sub());
    const user = userEvent.setup();
    render(<MesAbonnementsClient />);
    const row = await screen.findByRole('listitem', { name: 'Lames de Brume' });
    await user.click(within(row).getByRole('button', { name: "Reprendre l'abonnement" }));
    expect(api.resumeSubscription).toHaveBeenCalledWith('sub-1');
    expect(await within(row).findByRole('button', { name: "Annuler l'abonnement" })).toBeInTheDocument();
    expect(within(row).queryByText('Annulé')).not.toBeInTheDocument();
  });

  it('change tier: the scope\'s tiers, the current one marked; an upgrade states its price BEFORE commitment and the button the payment obligation', async () => {
    vi.mocked(api.previewTierChange).mockResolvedValue({ tier: { id: 't3', name: 'Mécène', priceCents: 1200 }, when: 'now', amountDueCents: 450, effectiveAt: null, prorationDate: 1_767_000_000 });
    vi.mocked(api.changeSubscriptionTier).mockResolvedValue({ subscription: sub({ tier: { id: 't3', name: 'Mécène', priceCents: 1200 } }), confirmUrl: null });
    const user = userEvent.setup();
    render(<MesAbonnementsClient />);
    const row = await screen.findByRole('listitem', { name: 'Lames de Brume' });
    await user.click(within(row).getByRole('button', { name: 'Changer de palier' }));

    const dialog = await screen.findByRole('dialog', { name: 'Changer de palier' });
    expect(api.getSupportTiers).toHaveBeenCalledWith('project', 'work-1');
    // The current tier is shown, marked, not a choice.
    expect(within(dialog).queryByRole('button', { name: /^Apprentissage/ })).not.toBeInTheDocument();
    expect(within(dialog).getByText('Votre palier')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /^Mécène, 12 € \/ mois/ }));
    expect(api.previewTierChange).toHaveBeenCalledWith('sub-1', 't3');
    expect(await within(dialog).findByText(/4,50 € pour la période en cours, prélevés maintenant/)).toBeInTheDocument();
    expect(dialog).toHaveTextContent('Le prochain prélèvement sera de 12 €.');
    // MR-7 fix round 2 (L221-28 13°): charged at once, the upgrade asks for the same waiver as subscribing.
    expect(within(dialog).getByRole('button', { name: 'Payer 4,50 € et changer de palier' })).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox', { name: "Je demande l'accès immédiat et je renonce à mon droit de rétractation" }));
    await user.click(within(dialog).getByRole('button', { name: 'Payer 4,50 € et changer de palier' }));

    // The instant the amount was computed at goes back: the charge is the amount shown.
    expect(api.changeSubscriptionTier).toHaveBeenCalledWith('sub-1', { tierId: 't3', prorationDate: 1_767_000_000, expectedAmountCents: 450, expectedPriceCents: 1200, withdrawalWaiver: true });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(row).getByText('Mécène')).toBeInTheDocument();
    expect(within(row).getByText('12 € / mois')).toBeInTheDocument();
  });

  it('the amount moved since the preview (a price edited, a renewal): the server\'s 409 is shown and the new amount priced again before any payment', async () => {
    vi.mocked(api.previewTierChange)
      .mockResolvedValueOnce({ tier: { id: 't3', name: 'Mécène', priceCents: 1200 }, when: 'now', amountDueCents: 450, effectiveAt: null, prorationDate: 1_767_000_000 })
      .mockResolvedValueOnce({ tier: { id: 't3', name: 'Mécène', priceCents: 1500 }, when: 'now', amountDueCents: 600, effectiveAt: null, prorationDate: 1_767_000_100 });
    vi.mocked(api.changeSubscriptionTier).mockRejectedValueOnce({ statusCode: 409, message: 'Le montant a changé depuis votre vérification : vérifiez-le à nouveau.' });
    const user = userEvent.setup();
    render(<MesAbonnementsClient />);
    await user.click(await screen.findByRole('button', { name: 'Changer de palier' }));
    const dialog = await screen.findByRole('dialog', { name: 'Changer de palier' });
    await user.click(within(dialog).getByRole('button', { name: /^Mécène/ }));
    await user.click(await within(dialog).findByRole('checkbox', { name: "Je demande l'accès immédiat et je renonce à mon droit de rétractation" }));
    await user.click(await within(dialog).findByRole('button', { name: 'Payer 4,50 € et changer de palier' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Le montant a changé depuis votre vérification : vérifiez-le à nouveau.');
    expect(await within(dialog).findByRole('button', { name: 'Payer 6 € et changer de palier' })).toBeInTheDocument();
    expect(api.changeSubscriptionTier).toHaveBeenCalledTimes(1);
  });

  it('DSP2: the bank asks for a confirmation, the supporter is sent to confirm the payment', async () => {
    const assign = vi.fn();
    const realLocation = window.location;
    Object.defineProperty(window, 'location', { configurable: true, value: { ...realLocation, assign } });
    vi.mocked(api.previewTierChange).mockResolvedValue({ tier: { id: 't3', name: 'Mécène', priceCents: 1200 }, when: 'now', amountDueCents: 3600, effectiveAt: null, prorationDate: 1_767_000_000 });
    vi.mocked(api.changeSubscriptionTier).mockResolvedValue({ subscription: sub(), confirmUrl: 'https://pay.example/confirm/1' });
    const user = userEvent.setup();
    render(<MesAbonnementsClient />);
    await user.click(await screen.findByRole('button', { name: 'Changer de palier' }));
    const dialog = await screen.findByRole('dialog', { name: 'Changer de palier' });
    await user.click(within(dialog).getByRole('button', { name: /^Mécène/ }));
    await user.click(await within(dialog).findByRole('checkbox', { name: "Je demande l'accès immédiat et je renonce à mon droit de rétractation" }));
    await user.click(await within(dialog).findByRole('button', { name: 'Payer 36 € et changer de palier' }));
    expect(await within(dialog).findByRole('status')).toHaveTextContent('Votre banque demande une confirmation');
    expect(assign).toHaveBeenCalledWith('https://pay.example/confirm/1');
    Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
  });

  it('a downgrade waits for the period end: perks kept, nothing charged; then « Palier … à partir du … » on the row', async () => {
    const end = inDays(15);
    vi.mocked(api.getMySubscriptions).mockResolvedValue(res([sub({ currentPeriodEnd: end })]));
    vi.mocked(api.previewTierChange).mockResolvedValue({ tier: { id: 't1', name: 'Lecture', priceCents: 300 }, when: 'renewal', amountDueCents: 0, effectiveAt: end, prorationDate: 1_767_000_000 });
    vi.mocked(api.changeSubscriptionTier).mockResolvedValue({ subscription: sub({ currentPeriodEnd: end, nextTier: { id: 't1', name: 'Lecture', priceCents: 300 } }), confirmUrl: null });
    const user = userEvent.setup();
    render(<MesAbonnementsClient />);
    const row = await screen.findByRole('listitem', { name: 'Lames de Brume' });
    await user.click(within(row).getByRole('button', { name: 'Changer de palier' }));
    const dialog = await screen.findByRole('dialog', { name: 'Changer de palier' });
    await user.click(within(dialog).getByRole('button', { name: /^Lecture, 3 € \/ mois/ }));
    expect(await within(dialog).findByText(new RegExp(`Vous gardez le palier Apprentissage et ses récompenses jusqu'au ${frDate(end)}`))).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Rien n'est prélevé maintenant");
    await user.click(within(dialog).getByRole('button', { name: `Changer de palier le ${frDate(end)}` }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(row).getByText(`Palier Lecture à partir du ${frDate(end)}`)).toBeInTheDocument();
    expect(within(row).getByText('Apprentissage')).toBeInTheDocument(); // the current tier until then
  });

  it('a scheduled downgrade can be cancelled: only « keep » or another lower tier are offered meanwhile', async () => {
    const end = inDays(15);
    const scheduled = sub({ currentPeriodEnd: end, nextTier: { id: 't1', name: 'Lecture', priceCents: 300 } });
    vi.mocked(api.getMySubscriptions).mockResolvedValue(res([scheduled]));
    vi.mocked(api.previewTierChange).mockResolvedValue({ tier: { id: 't2', name: 'Apprentissage', priceCents: 600 }, when: 'keep', amountDueCents: 0, effectiveAt: null, prorationDate: 1_767_000_000 });
    vi.mocked(api.changeSubscriptionTier).mockResolvedValue({ subscription: sub({ currentPeriodEnd: end }), confirmUrl: null });
    const user = userEvent.setup();
    render(<MesAbonnementsClient />);
    const row = await screen.findByRole('listitem', { name: 'Lames de Brume' });
    await user.click(within(row).getByRole('button', { name: 'Changer de palier' }));
    const dialog = await screen.findByRole('dialog', { name: 'Changer de palier' });
    expect(dialog).toHaveTextContent(`Passage au palier Lecture prévu le ${frDate(end)}.`);
    expect(within(dialog).queryByRole('button', { name: /^Mécène/ })).not.toBeInTheDocument(); // no upgrade meanwhile
    await user.click(within(dialog).getByRole('button', { name: /^Apprentissage, 6 € \/ mois/ }));
    await user.click(await within(dialog).findByRole('button', { name: 'Garder le palier Apprentissage' }));
    expect(api.changeSubscriptionTier).toHaveBeenCalledWith('sub-1', { tierId: 't2', prorationDate: 1_767_000_000, expectedAmountCents: 0, expectedPriceCents: 600 });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(row).queryByText(/à partir du/)).not.toBeInTheDocument();
  });

  it('a renewal in flight never shows a next charge in the past; a profile subscription shows the creator\'s avatar', async () => {
    vi.mocked(api.getMySubscriptions).mockResolvedValue(
      res([sub({ currentPeriodEnd: inDays(-0.01) }), sub({ id: 'sub-2', scope: 'profile', scopeId: 'acc-yuki', scopeTitle: 'Yuki Moreau', scopePath: '/soutenir/profil/yuki', avatar: 'https://cdn.example/yuki.png' })]),
    );
    const { container } = render(<MesAbonnementsClient />);
    const row = await screen.findByRole('listitem', { name: 'Lames de Brume' });
    expect(within(row).getByText('Renouvellement en cours')).toBeInTheDocument();
    expect(within(row).queryByText(/^Prochain prélèvement/)).not.toBeInTheDocument();
    const yuki = screen.getByRole('listitem', { name: 'Yuki Moreau' });
    expect((yuki.querySelector('span[aria-hidden="true"]') as HTMLElement).style.backgroundImage).toContain('https://cdn.example/yuki.png');
    expect(container).toBeTruthy();
  });

  it('back from the confirmation page: paid, or nothing changed', async () => {
    const { unmount } = render(<MesAbonnementsClient palier="ok" />);
    expect(await screen.findByText('Paiement confirmé : votre nouveau palier s\'affiche dès sa prise en compte.')).toBeInTheDocument();
    unmount();
    render(<MesAbonnementsClient palier="annule" />);
    expect(await screen.findByText('Paiement annulé : votre palier ne change pas.')).toBeInTheDocument();
  });

  it('a failed payment is said plainly, and can still be cancelled; an ended one offers to subscribe again', async () => {
    vi.mocked(api.getMySubscriptions).mockResolvedValue(
      res([
        sub({ status: 'past_due', currentPeriodEnd: inDays(-1) }),
        sub({ id: 'sub-2', scope: 'profile', scopeId: 'acc-yuki', scopeTitle: 'Yuki Moreau', scopePath: '/soutenir/profil/yuki-moreau', status: 'cancelled', currentPeriodEnd: '2026-11-20T12:00:00.000Z', cancelledAt: '2026-11-01T12:00:00.000Z' }),
      ]),
    );
    render(<MesAbonnementsClient />);
    const failing = await screen.findByRole('listitem', { name: 'Lames de Brume' });
    expect(within(failing).getByText('Paiement refusé')).toBeInTheDocument();
    expect(within(failing).getByText(/Le dernier prélèvement n'est pas passé/)).toBeInTheDocument();
    expect(within(failing).getByRole('button', { name: "Annuler l'abonnement" })).toBeInTheDocument();
    expect(within(failing).queryByRole('button', { name: 'Changer de palier' })).not.toBeInTheDocument();

    const ended = screen.getByRole('listitem', { name: 'Yuki Moreau' });
    expect(within(ended).getByText('Terminé le 20 novembre 2026')).toBeInTheDocument();
    expect(within(ended).getByRole('link', { name: 'Se réabonner' })).toHaveAttribute('href', '/soutenir/profil/yuki-moreau');
    expect(within(ended).queryByRole('button')).not.toBeInTheDocument();
  });

  it('states: empty, loading, error with retry, « Voir plus »', async () => {
    vi.mocked(api.getMySubscriptions).mockResolvedValueOnce(res([]));
    const { unmount } = render(<MesAbonnementsClient />);
    expect(await screen.findByText("Vous ne soutenez personne pour l'instant")).toBeInTheDocument();
    unmount();

    vi.mocked(api.getMySubscriptions).mockReturnValueOnce(new Promise(() => undefined));
    const loading = render(<MesAbonnementsClient />);
    expect(screen.getByRole('status', { name: 'Chargement des abonnements…' })).toBeInTheDocument();
    loading.unmount();

    vi.mocked(api.getMySubscriptions).mockRejectedValueOnce({ statusCode: 403, message: 'Interdit' }).mockResolvedValueOnce(res([sub()], 'sub-1')).mockResolvedValueOnce(res([sub({ id: 'sub-0', scopeTitle: 'Carnet d’encre' })]));
    const user = userEvent.setup();
    render(<MesAbonnementsClient />);
    expect(await screen.findByText('Impossible de charger vos abonnements.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Réessayer' }));
    await user.click(await screen.findByRole('button', { name: 'Voir plus' }));
    expect(api.getMySubscriptions).toHaveBeenLastCalledWith('sub-1');
    expect(await screen.findByRole('listitem', { name: 'Carnet d’encre' })).toBeInTheDocument();
  });

  it('signed out: a way to sign in, no request', () => {
    session.account = null;
    render(<MesAbonnementsClient />);
    expect(screen.getByRole('link', { name: 'Se connecter' })).toHaveAttribute('href', '/connexion?redirect=/mes-abonnements');
    expect(api.getMySubscriptions).not.toHaveBeenCalled();
  });
});
