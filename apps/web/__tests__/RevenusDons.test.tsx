import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, DonationItem, DonationsResponse } from '@encre-et-plume/shared';
import { MESSAGE_MAX_LENGTH } from '@encre-et-plume/shared';

const { session } = vi.hoisted(() => ({ session: { account: null as AccountSummary | null, loading: false } }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock('../lib/session', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({ usePathname: () => '/revenus/dons' }));
vi.mock('../lib/api', () => ({ getDonations: vi.fn(), thankDonation: vi.fn(), getRevenueOverview: vi.fn() }));

import * as api from '../lib/api';
import DonsClient from '../components/revenus/DonsClient';
import RevenusShell from '../components/revenus/RevenusShell';

const HOUR = 3_600_000;
const donation = (over: Partial<DonationItem> = {}): DonationItem => ({
  id: 'd1',
  scope: 'project',
  scopeId: 'w1',
  scopeTitle: 'Lames de Brume',
  amountCents: 2000,
  message: 'La planche de la pluie au Ch.2 est sublime, continue !',
  paidAt: new Date(Date.now() - 5 * HOUR).toISOString(),
  thankedAt: null,
  donor: { id: 'acc-mira', displayName: 'Mira Kato', slug: 'mira-k', avatar: null },
  ...over,
});
const res = (over: Partial<DonationsResponse> = {}): DonationsResponse => ({
  stats: { thisMonthTotalCents: 16800, count: 14, averageCents: 1200, largestCents: 5000 },
  items: [
    donation(),
    donation({ id: 'd2', amountCents: 5000, message: null, donor: null, scope: 'profile', scopeTitle: null, scopeId: 'acc-owner' }),
    donation({ id: 'd3', amountCents: 800, message: 'Hâte du prochain chapitre', thankedAt: new Date().toISOString(), donor: { id: 'acc-hugo', displayName: 'Hugo Martin', slug: 'hugo-m', avatar: null } }),
  ],
  nextCursor: null,
  ...over,
});

describe('DonsClient (MR-3 « Revenus » › « Dons »)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    session.account = { id: 'acc-owner', displayName: 'Camille Roux', slug: 'camille' } as AccountSummary;
    session.loading = false;
    vi.mocked(api.getDonations).mockResolvedValue(res());
    vi.mocked(api.getRevenueOverview).mockResolvedValue({
      myMonthlyCents: 0, thisMonth: { totalCents: 0, subscriptionsCents: 0, donationsCents: 0 }, subscribers: { count: 0, delta: 0 }, grossCents: 0, projectCount: 0, nextPayoutDate: '2027-01-01T00:00:00.000Z',
    });
  });

  it('the « Revenus » header (MR-5 shell) with the « Dons » tab current, and four labelled stat cards for this month', async () => {
    render(
      <RevenusShell>
        <DonsClient />
      </RevenusShell>,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Revenus' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Dons' })).toHaveAttribute('aria-current', 'page');
    const stats = await screen.findByRole('list', { name: 'Dons du mois' });
    const card = (label: string) => within(stats).getByRole('listitem', { name: label });
    expect(card('Dons ce mois')).toHaveTextContent('168 €');
    expect(card('Nombre de dons')).toHaveTextContent('14');
    expect(card('Don moyen')).toHaveTextContent('12 €');
    expect(card('Plus gros don')).toHaveTextContent('50 €');
  });

  it('« Derniers dons »: donor, relative time, the work it went to, amount, message, « Remercier » naming the donor; rows are keyboard-reachable', async () => {
    render(<DonsClient />);
    const list = await screen.findByRole('list', { name: 'Derniers dons' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    const mira = rows[0];
    expect(mira).toHaveAttribute('tabIndex', '0');
    expect(within(mira).getByText('Mira Kato')).toBeInTheDocument();
    expect(within(mira).getByText('il y a 5 h')).toBeInTheDocument();
    expect(within(mira).getByText('Lames de Brume')).toBeInTheDocument();
    expect(within(mira).getByText('20 €')).toBeInTheDocument();
    expect(within(mira).getByText(/La planche de la pluie au Ch.2 est sublime, continue !/)).toBeInTheDocument();
    expect(within(mira).getByRole('button', { name: 'Remercier Mira Kato' })).toBeInTheDocument();

    // A deleted or hidden donor: « Anonyme », the profile tag, no thanks possible.
    expect(within(rows[1]).getByText('Anonyme')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Profil')).toBeInTheDocument();
    expect(within(rows[1]).queryByRole('button')).not.toBeInTheDocument();

    // Already thanked: the acknowledged state instead of the action.
    expect(within(rows[2]).getByText('Merci envoyé')).toBeInTheDocument();
    expect(within(rows[2]).queryByRole('button', { name: /Remercier/ })).not.toBeInTheDocument();
  });

  it('« Remercier » opens a composer to the donor; sending marks the donation thanked', async () => {
    vi.mocked(api.thankDonation).mockResolvedValue(donation({ thankedAt: new Date().toISOString() }));
    const user = userEvent.setup();
    render(<DonsClient />);
    await user.click(await screen.findByRole('button', { name: 'Remercier Mira Kato' }));
    const dialog = screen.getByRole('dialog', { name: 'Remercier Mira Kato' });
    const text = within(dialog).getByLabelText('Votre message');
    expect(text).toHaveValue('Merci beaucoup pour votre don et votre message !');
    await user.clear(text);
    await user.type(text, 'Merci Mira, la suite arrive vite !');
    await user.click(within(dialog).getByRole('button', { name: 'Envoyer' }));
    expect(api.thankDonation).toHaveBeenCalledWith('d1', 'Merci Mira, la suite arrive vite !');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const row = screen.getAllByRole('listitem').find((li) => li.textContent?.includes('Mira Kato'))!;
    expect(within(row).getByText('Merci envoyé')).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Remercier Mira Kato' })).not.toBeInTheDocument();
  });

  it('the suggested thanks only mention a message when the donor left one; « Remercier » is a full tap target', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getDonations).mockResolvedValue(res({ items: [donation({ message: null })] }));
    render(<DonsClient />);
    const remercier = await screen.findByRole('button', { name: 'Remercier Mira Kato' });
    expect(remercier.style.minHeight).toBe('44px');
    await user.click(remercier);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByLabelText('Votre message')).toHaveValue('Merci beaucoup pour votre don !');
    // The composer takes what a direct message takes (MC-9's bound), and its buttons are full tap targets.
    expect(within(dialog).getByLabelText('Votre message')).toHaveAttribute('maxLength', String(MESSAGE_MAX_LENGTH));
    expect(within(dialog).getByRole('button', { name: 'Annuler' }).style.minHeight).toBe('44px');
    expect(within(dialog).getByRole('button', { name: 'Envoyer' }).style.minHeight).toBe('44px');
  });

  it('a thank-you that cannot be sent stays in the composer with the reason', async () => {
    vi.mocked(api.thankDonation).mockRejectedValue({ statusCode: 400, message: "Ce membre n'accepte que les messages de ses contacts." });
    const user = userEvent.setup();
    render(<DonsClient />);
    await user.click(await screen.findByRole('button', { name: 'Remercier Mira Kato' }));
    const dialog = screen.getByRole('dialog', { name: 'Remercier Mira Kato' });
    await user.click(within(dialog).getByRole('button', { name: 'Envoyer' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent("Ce membre n'accepte que les messages de ses contacts.");
    expect(screen.getByRole('button', { name: 'Remercier Mira Kato' })).toBeInTheDocument();
  });

  it('empty, loading and error states', async () => {
    vi.mocked(api.getDonations).mockResolvedValueOnce(res({ items: [], stats: { thisMonthTotalCents: 0, count: 0, averageCents: 0, largestCents: 0 } }));
    const { unmount } = render(<DonsClient />);
    expect(screen.getByRole('status', { name: 'Chargement des dons…' })).toBeInTheDocument();
    expect(await screen.findByText("Aucun don pour l'instant")).toBeInTheDocument();
    unmount();

    vi.mocked(api.getDonations).mockRejectedValueOnce({ statusCode: 403, message: 'Interdit' });
    render(<DonsClient />);
    expect(await screen.findByText('Impossible de charger les dons.')).toBeInTheDocument();
    vi.mocked(api.getDonations).mockResolvedValueOnce(res());
    await userEvent.setup().click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByRole('list', { name: 'Derniers dons' })).toBeInTheDocument();
  });

  it('« Voir plus » pages on with the cursor', async () => {
    vi.mocked(api.getDonations)
      .mockResolvedValueOnce(res({ items: [donation()], nextCursor: 'd1' }))
      .mockResolvedValueOnce(res({ items: [donation({ id: 'd9', donor: { id: 'acc-nora', displayName: 'Nora Vidal', slug: 'nora-v', avatar: null } })], nextCursor: null }));
    const user = userEvent.setup();
    render(<DonsClient />);
    await user.click(await screen.findByRole('button', { name: 'Voir plus' }));
    expect(api.getDonations).toHaveBeenLastCalledWith('d1');
    expect(await screen.findByText('Nora Vidal')).toBeInTheDocument();
    expect(screen.getByText('Mira Kato')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Voir plus' })).not.toBeInTheDocument();
  });

  it('signed out: the shell offers a way to sign in back to this tab, no request', () => {
    session.account = null;
    render(
      <RevenusShell>
        <DonsClient />
      </RevenusShell>,
    );
    expect(screen.getByRole('link', { name: 'Se connecter' })).toHaveAttribute('href', '/connexion?redirect=/revenus/dons');
    expect(api.getDonations).not.toHaveBeenCalled();
  });
});
