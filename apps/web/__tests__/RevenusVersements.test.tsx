import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, PayoutBalance, PayoutMethodResponse, PayoutRow, PayoutsResponse } from '@encre-et-plume/shared';
import { PAYOUTS_FROZEN_MESSAGE, payoutBreakdown, payoutPeriodLabel } from '@encre-et-plume/shared';

const { session } = vi.hoisted(() => ({ session: { account: null as AccountSummary | null, loading: false } }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock('../lib/session', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({ usePathname: () => '/revenus/versements' }));
vi.mock('../lib/api', () => ({
  getPayoutBalance: vi.fn(),
  getPayouts: vi.fn(),
  getPayoutMethod: vi.fn(),
  savePayoutMethod: vi.fn(),
  startPayoutVerification: vi.fn(),
  withdrawPayout: vi.fn(),
  getRevenueOverview: vi.fn(),
}));

import * as api from '../lib/api';
import VersementsClient from '../components/revenus/VersementsClient';
import RevenusShell from '../components/revenus/RevenusShell';

const balance = (over: Partial<PayoutBalance> = {}): PayoutBalance => ({
  availableCents: 124_000,
  pendingCents: 0,
  currency: 'eur',
  nextScheduledDate: '2026-07-01T00:00:00.000Z',
  since: '2026-06-02T10:00:00.000Z',
  breakdown: payoutBreakdown(124_000),
  minimumCents: 1000,
  blocked: null,
  ...over,
});
const row = (over: Partial<PayoutRow> = {}): PayoutRow => ({
  id: 'po-1',
  periodLabel: 'Mai 2026',
  periodStart: '2026-05-02T10:00:00.000Z',
  periodEnd: '2026-05-30T10:00:00.000Z',
  ...payoutBreakdown(68_000),
  status: 'paid',
  requestedAt: '2026-06-01T06:00:00.000Z',
  paidAt: '2026-06-01T06:00:05.000Z',
  ...over,
});
const history = (items: PayoutRow[] = [row(), row({ id: 'po-0', periodLabel: 'Avril 2026', ...payoutBreakdown(59_800) })]): PayoutsResponse => ({ items, nextCursor: null });
const method = (over: Partial<NonNullable<PayoutMethodResponse['method']>> | null = {}): PayoutMethodResponse => ({
  method: over === null ? null : { ibanMasked: '····4471', verified: true, ...over },
});

describe('VersementsClient (MR-6 « Revenus » › « Versements »)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    session.account = { id: 'acc-owner', displayName: 'Camille Roux', slug: 'camille' } as AccountSummary;
    vi.mocked(api.getPayoutBalance).mockResolvedValue(balance());
    vi.mocked(api.getPayouts).mockResolvedValue(history());
    vi.mocked(api.getPayoutMethod).mockResolvedValue(method());
    vi.mocked(api.getRevenueOverview).mockResolvedValue({
      myMonthlyCents: 0, thisMonth: { totalCents: 0, subscriptionsCents: 0, donationsCents: 0 }, subscribers: { count: 0, delta: 0 }, grossCents: 0, projectCount: 0, nextPayoutDate: '2026-07-01T00:00:00.000Z',
    });
  });

  it('the « Versements » tab joins the « Revenus » tab row, current', async () => {
    render(
      <RevenusShell>
        <VersementsClient />
      </RevenusShell>,
    );
    expect(screen.getByRole('link', { name: 'Versements' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Versements' })).toHaveAttribute('href', '/revenus/versements');
  });

  it('« Solde disponible » prominently, with the next automatic payout and both actions', async () => {
    render(<VersementsClient />);
    const card = await screen.findByRole('region', { name: 'Solde disponible' });
    expect(within(card).getByText(/1\s240\s€/)).toBeInTheDocument();
    expect(card).toHaveTextContent('Prochain versement automatique le 1 juil.');
    expect(within(card).getByRole('button', { name: 'Retirer maintenant' })).toBeEnabled();
    expect(within(card).getByRole('button', { name: 'Calendrier' })).toBeEnabled();
  });

  it('« Méthode de versement »: the masked IBAN (read as « se terminant par »), « Modifier » and the fee note', async () => {
    render(<VersementsClient />);
    const card = await screen.findByRole('region', { name: 'Méthode de versement' });
    expect(card).toHaveTextContent('IBAN ····4471');
    expect(within(card).getByText('IBAN se terminant par 4471')).toHaveClass('ep-rev-sr');
    expect(within(card).getByRole('button', { name: 'Modifier' })).toBeInTheDocument();
    expect(card).toHaveTextContent('Commission plateforme 8 % + TVA');
  });

  it('fix round 1: the last 7 days are « En attente », shown apart, and the « À venir » row counts both', async () => {
    vi.mocked(api.getPayoutBalance).mockResolvedValue(balance({ pendingCents: 12_000, since: new Date().toISOString() }));
    render(<VersementsClient />);
    const card = await screen.findByRole('region', { name: 'Solde disponible' });
    expect(card).toHaveTextContent(/1\s240\s€/);
    expect(card).toHaveTextContent('En attente : 120 €');
    expect(card).toHaveTextContent('7 jours');
    const rows = within(screen.getByRole('table', { name: 'Historique des versements' })).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveClass('ep-row-hover');
    expect(rows[0]).toHaveTextContent(/1\s360\s€/);
  });

  it('the history: Période / Brut / Net versé / Statut, this period first « À venir », then the payouts « Versé », status as text', async () => {
    const since = new Date().toISOString();
    vi.mocked(api.getPayoutBalance).mockResolvedValue(balance({ since }));
    render(<VersementsClient />);
    const table = await screen.findByRole('table', { name: 'Historique des versements' });
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Période', 'Brut', 'Net versé', 'Statut']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent(payoutPeriodLabel(since, since));
    expect(rows[0]).toHaveTextContent(/1\s240\s€/);
    expect(rows[0]).toHaveTextContent(/1\s120,96\s€/); // net of 8 % + VAT on it
    expect(within(rows[0]).getByText('À venir')).toBeInTheDocument();
    expect(rows[1]).toHaveTextContent('Mai 2026');
    expect(within(rows[1]).getByText('Versé')).toBeInTheDocument();
  });

  it('fix round 1: a payout the bank refused reads « Virement refusé » (text, not colour only)', async () => {
    vi.mocked(api.getPayouts).mockResolvedValue(history([row({ status: 'bank_failed' })]));
    render(<VersementsClient />);
    const table = await screen.findByRole('table', { name: 'Historique des versements' });
    expect(within(table).getByText('Virement refusé')).toBeInTheDocument();
  });

  it('AD-12 round 2: over the minimum but nothing left to pay after a negative adjustment: disabled with that reason', async () => {
    vi.mocked(api.getPayoutBalance).mockResolvedValue(balance({ availableCents: 1000, breakdown: payoutBreakdown(20_000, -19_000), blocked: 'no_net' }));
    render(<VersementsClient />);
    const withdraw = await screen.findByRole('button', { name: 'Retirer maintenant' });
    expect(withdraw).toBeDisabled();
    expect(withdraw).toHaveAccessibleDescription(/il ne reste rien à verser/);
  });

  it('AD-12 round 2: a payout that carried an adjustment says so beside its gross, so gross minus fees plus adjustment is the net', async () => {
    vi.mocked(api.getPayouts).mockResolvedValue(history([row({ ...payoutBreakdown(68_000, 640) })]));
    render(<VersementsClient />);
    const table = await screen.findByRole('table', { name: 'Historique des versements' });
    const r = within(table).getAllByRole('row')[2]; // after this period's « À venir » row
    expect(r).toHaveTextContent('frais − 65,28 €');
    expect(r).toHaveTextContent('ajustement + 6,40 €');
    expect(r).toHaveTextContent('621,12 €'); // 680 − 65,28 + 6,40
  });

  it('AD-12: a payout parked by a freeze reads « Suspendu »', async () => {
    vi.mocked(api.getPayouts).mockResolvedValue(history([row({ status: 'held' })]));
    render(<VersementsClient />);
    const table = await screen.findByRole('table', { name: 'Historique des versements' });
    expect(within(table).getByText('Suspendu')).toBeInTheDocument();
  });

  it('AD-12 ruling: a balance adjustment is paid as it is: its own line, no commission on it; the balance confirmed is what is sent', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getPayoutBalance).mockResolvedValue(balance({ availableCents: 10_640, breakdown: payoutBreakdown(10_000, 640) }));
    vi.mocked(api.withdrawPayout).mockResolvedValue(row({ id: 'po-3', status: 'upcoming', paidAt: null, ...payoutBreakdown(10_000, 640) }));
    render(<VersementsClient />);
    await user.click(await screen.findByRole('button', { name: 'Retirer maintenant' }));
    const dialog = screen.getByRole('dialog', { name: 'Retirer maintenant' });
    const line = (term: string) => within(dialog).getByText(term).closest('div')!;
    expect(line('Commission (8 %)')).toHaveTextContent('− 8 €'); // on the 100 € of revenue only
    expect(line('Ajustement (sans commission)')).toHaveTextContent('+ 6,40 €');
    expect(line('Net versé')).toHaveTextContent('96,80 €'); // 100 − 8 − 1,60 + 6,40
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer le retrait' }));
    expect(api.withdrawPayout).toHaveBeenCalledWith(10_640);
  });

  it('« Retirer maintenant »: a confirmation with the gross, the 8 % commission, the VAT and the net; confirmed, the exact gross is sent', async () => {
    const user = userEvent.setup();
    vi.mocked(api.withdrawPayout).mockResolvedValue(row({ id: 'po-2', status: 'upcoming', paidAt: null, ...payoutBreakdown(124_000) }));
    render(<VersementsClient />);
    await user.click(await screen.findByRole('button', { name: 'Retirer maintenant' }));
    const dialog = screen.getByRole('dialog', { name: 'Retirer maintenant' });
    const line = (term: string) => within(dialog).getByText(term).closest('div')!;
    expect(line('Brut')).toHaveTextContent(/1\s240\s€/);
    expect(line('Commission (8 %)')).toHaveTextContent('99,20 €');
    expect(line('TVA sur la commission (20 %)')).toHaveTextContent('19,84 €');
    expect(line('Net versé')).toHaveTextContent(/1\s120,96\s€/);
    vi.mocked(api.getPayoutBalance).mockResolvedValue(balance({ availableCents: 0, breakdown: payoutBreakdown(0), since: null, blocked: 'in_flight' }));
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer le retrait' }));
    expect(api.withdrawPayout).toHaveBeenCalledWith(124_000);
    expect(await screen.findByRole('status')).toHaveTextContent('Retrait demandé');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('no method: « Retirer maintenant » is disabled with its reason, and the method card prompts to add an IBAN', async () => {
    vi.mocked(api.getPayoutMethod).mockResolvedValue(method(null));
    vi.mocked(api.getPayoutBalance).mockResolvedValue(balance({ blocked: 'no_method' }));
    render(<VersementsClient />);
    const withdraw = await screen.findByRole('button', { name: 'Retirer maintenant' });
    expect(withdraw).toBeDisabled();
    expect(withdraw).toHaveAccessibleDescription('Ajoutez un IBAN pour retirer vos gains.');
    expect(within(screen.getByRole('region', { name: 'Méthode de versement' })).getByRole('button', { name: 'Ajouter un IBAN' })).toBeInTheDocument();
  });

  it('AD-12: payouts frozen by the staff: disabled, sending the creator to the support (the motif stays the staff\'s)', async () => {
    vi.mocked(api.getPayoutBalance).mockResolvedValue(balance({ blocked: 'frozen' }));
    render(<VersementsClient />);
    const withdraw = await screen.findByRole('button', { name: 'Retirer maintenant' });
    expect(withdraw).toBeDisabled();
    expect(withdraw).toHaveAccessibleDescription(PAYOUTS_FROZEN_MESSAGE);
  });

  it('only « en attente » money: disabled, saying when it becomes available', async () => {
    vi.mocked(api.getPayoutBalance).mockResolvedValue(balance({ availableCents: 0, pendingCents: 2500, breakdown: payoutBreakdown(0), blocked: 'pending' }));
    render(<VersementsClient />);
    expect(await screen.findByRole('button', { name: 'Retirer maintenant' })).toHaveAccessibleDescription('Vos derniers gains sont en attente : disponibles 7 jours après chaque paiement.');
  });

  it('a low balance: disabled with the minimum named', async () => {
    vi.mocked(api.getPayoutBalance).mockResolvedValue(balance({ availableCents: 450, breakdown: payoutBreakdown(450), blocked: 'below_minimum' }));
    render(<VersementsClient />);
    expect(await screen.findByRole('button', { name: 'Retirer maintenant' })).toHaveAccessibleDescription('Retrait possible à partir de 10 €.');
  });

  it('« Modifier »: the IBAN is checked here (format and checksum) before it is sent; saved, the masked value shows', async () => {
    const user = userEvent.setup();
    vi.mocked(api.savePayoutMethod).mockResolvedValue(method({ ibanMasked: '····0189' }));
    render(<VersementsClient />);
    await user.click(await screen.findByRole('button', { name: 'Modifier' }));
    const dialog = screen.getByRole('dialog', { name: 'Méthode de versement' });
    const input = within(dialog).getByLabelText('IBAN');
    await user.type(input, 'FR76 3000 6000 0112 3456 7890 188');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent("Cet IBAN n'est pas valide : vérifiez-le.");
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(api.savePayoutMethod).not.toHaveBeenCalled();
    await user.clear(input);
    await user.type(input, 'FR76 3000 6000 0112 3456 7890 189');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(api.savePayoutMethod).toHaveBeenCalledWith('FR76 3000 6000 0112 3456 7890 189');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('region', { name: 'Méthode de versement' })).toHaveTextContent('IBAN ····0189');
  });

  it('a method the provider still checks: « en cours de vérification »; its page is asked for only on « Terminer la vérification »', async () => {
    const user = userEvent.setup();
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    vi.mocked(api.getPayoutMethod).mockResolvedValue(method({ verified: false }));
    vi.mocked(api.getPayoutBalance).mockResolvedValue(balance({ blocked: 'unverified' }));
    vi.mocked(api.startPayoutVerification).mockRejectedValueOnce({ statusCode: 502, message: "La vérification n'a pas pu démarrer. Réessayez dans un instant." });
    vi.mocked(api.startPayoutVerification).mockResolvedValueOnce({ url: 'https://connect.stripe.com/setup/x' });
    render(<VersementsClient />);
    const card = await screen.findByRole('region', { name: 'Méthode de versement' });
    expect(card).toHaveTextContent('Vérification en cours');
    expect(api.startPayoutVerification).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Retirer maintenant' })).toHaveAccessibleDescription('Votre IBAN est en cours de vérification.');
    await user.click(within(card).getByRole('button', { name: 'Terminer la vérification' }));
    expect(await within(card).findByRole('alert')).toHaveTextContent("La vérification n'a pas pu démarrer.");
    await user.click(within(card).getByRole('button', { name: 'Terminer la vérification' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://connect.stripe.com/setup/x'));
    vi.unstubAllGlobals();
  });

  it('the method cannot be read: the balance and the history still show, the card says so', async () => {
    vi.mocked(api.getPayoutMethod).mockRejectedValue({ statusCode: 503, message: 'down' });
    render(<VersementsClient />);
    expect(await screen.findByRole('region', { name: 'Solde disponible' })).toHaveTextContent(/1\s240\s€/);
    expect(screen.getByRole('region', { name: 'Méthode de versement' })).toHaveTextContent('Impossible de charger votre méthode de versement.');
    expect(screen.getByRole('table', { name: 'Historique des versements' })).toBeInTheDocument();
  });

  it('« Calendrier »: the automatic payout dates and the rules', async () => {
    const user = userEvent.setup();
    render(<VersementsClient />);
    await user.click(await screen.findByRole('button', { name: 'Calendrier' }));
    const dialog = screen.getByRole('dialog', { name: 'Calendrier des versements' });
    expect(within(dialog).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['1 juillet 2026', '1 août 2026', '1 septembre 2026']);
    expect(dialog).toHaveTextContent('à partir de 10 €');
  });

  it('nothing earned yet: the empty history; an error is terminal with « Réessayer »', async () => {
    vi.mocked(api.getPayoutBalance).mockResolvedValue(balance({ availableCents: 0, breakdown: payoutBreakdown(0), since: null, blocked: 'below_minimum' }));
    vi.mocked(api.getPayouts).mockResolvedValue(history([]));
    const { unmount } = render(<VersementsClient />);
    expect(await screen.findByText("Aucun versement pour l'instant")).toBeInTheDocument();
    unmount();
    vi.mocked(api.getPayoutBalance).mockRejectedValue({ statusCode: 403, message: 'Interdit' });
    render(<VersementsClient />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Impossible de charger vos versements.');
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
  });
});
