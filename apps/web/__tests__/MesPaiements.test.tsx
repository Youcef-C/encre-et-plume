import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountSummary, PaymentDto, PaymentsResponse } from '@encre-et-plume/shared';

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
  getMyPayments: vi.fn(),
  requestRefund: vi.fn(),
  downloadReceipt: vi.fn(),
  downloadCreditNote: vi.fn(),
}));

import * as api from '../lib/api';
import MesPaiementsClient from '../components/paiements/MesPaiementsClient';

const pay = (over: Partial<PaymentDto> = {}): PaymentDto => ({
  id: 'pay-1',
  kind: 'donation',
  tierName: null,
  recipient: 'Lames de Brume',
  amountCents: 1500,
  currency: 'eur',
  vatCents: null,
  refundedCents: 0,
  status: 'paid',
  receiptNumber: 'EP-000042',
  createdAt: '2026-12-13T10:00:00.000Z',
  paidAt: '2026-12-13T10:00:00.000Z',
  refundable: true,
  refundRequest: null,
  creditNotes: [],
  ...over,
});
const res = (items: PaymentDto[], nextCursor: string | null = null): PaymentsResponse => ({ items, nextCursor });

const ROWS = [
  pay(),
  // A payment first refused on the 28th, paid on the 1st: its date is the paid one.
  pay({ id: 'pay-2', kind: 'subscription', tierName: 'Mécène', recipient: 'Yuki Moreau', amountCents: 450, createdAt: '2026-11-28T10:00:00.000Z', paidAt: '2026-12-01T10:00:00.000Z', refundable: false, receiptNumber: 'EP-000040' }),
  pay({ id: 'pay-3', status: 'failed', receiptNumber: null, refundable: false, createdAt: '2026-11-20T10:00:00.000Z', paidAt: null }),
  pay({ id: 'pay-4', status: 'refunded', refundedCents: 1500, refundable: false, receiptNumber: 'EP-000031', createdAt: '2026-11-02T10:00:00.000Z', paidAt: '2026-11-02T10:00:00.000Z',
    creditNotes: [
      { refundId: 'ref-3', number: 'AV-000002', amountCents: 1500, issuedAt: '2026-11-04T10:00:00.000Z', status: 'cancelled' },
      { refundId: 'ref-4', number: 'AV-000003', amountCents: 1500, issuedAt: '2026-11-05T10:00:00.000Z', status: 'issued' },
    ],
    refundRequest: { id: 'rr-1', reason: 'paid_by_mistake', details: null, status: 'approved', decisionNote: null, createdAt: '2026-11-03T10:00:00.000Z', decidedAt: '2026-11-04T10:00:00.000Z' } }),
  pay({ id: 'pay-5', refundable: false, receiptNumber: 'EP-000030', createdAt: '2026-10-30T10:00:00.000Z',
    refundRequest: { id: 'rr-2', reason: 'other', details: null, status: 'denied', decisionNote: 'Le contenu a bien été livré.', createdAt: '2026-10-31T10:00:00.000Z', decidedAt: '2026-11-01T10:00:00.000Z' } }),
];

describe('MesPaiementsClient (MR-7 « Mes paiements »)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    session.account = { id: 'acc-fan', displayName: 'Théo Lambert', slug: 'theo' } as AccountSummary;
    vi.mocked(api.getMyPayments).mockResolvedValue(res(ROWS));
  });

  it('a table of my payments, newest first: Date, Description (what and to whom), Montant, Statut as text', async () => {
    render(<MesPaiementsClient />);
    expect(screen.getByRole('heading', { level: 1, name: 'Mes paiements' })).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: 'Paiements' });
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Date', 'Description', 'Montant', 'Statut', 'Actions']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveClass('ep-row-hover');
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveTextContent('13 décembre 2026');
    expect(rows[0]).toHaveTextContent('Don Lames de Brume');
    expect(rows[0]).toHaveTextContent('15 €');
    expect(rows[0]).toHaveTextContent('Payé');
    expect(rows[1]).toHaveTextContent('Abonnement, palier Mécène Yuki Moreau');
    expect(rows[1]).toHaveTextContent('1 décembre 2026'); // the paid date
    expect(rows[1]).toHaveTextContent('4,50 €');
    expect(rows[2]).toHaveTextContent('Échoué');
    expect(rows[3]).toHaveTextContent('Remboursé');
    expect(rows[3]).toHaveTextContent('Demande acceptée');
    expect(rows[4]).toHaveTextContent('Demande refusée : Le contenu a bien été livré.');
    // « Remboursé » and « Échoué » read as different states, not one grey pill (fix round 1).
    const pill = (row: HTMLElement, text: string) => within(row).getByText(text).className;
    expect(pill(rows[3], 'Remboursé')).toContain('ep-pay-status--refunded');
    expect(pill(rows[2], 'Échoué')).toContain('ep-pay-status--failed');
    expect(pill(rows[3], 'Remboursé')).not.toContain('ep-pay-status--failed');
  });

  it('Task 25: in « Voir en tant que » the payments show, the receipts (private documents) cannot be downloaded', async () => {
    session.account = { id: 'acc-fan', displayName: 'Théo Lambert', slug: 'theo', viewAs: { by: 'Awa Admin', until: '2099-01-01T00:00:00.000Z' } } as AccountSummary;
    render(<MesPaiementsClient />);
    const table = await screen.findByRole('table', { name: 'Paiements' });
    const receipt = within(within(table).getAllByRole('row')[1]).getByRole('button', { name: /Reçu \(PDF\)/ });
    expect(receipt).toBeDisabled();
    await userEvent.click(receipt);
    expect(api.downloadReceipt).not.toHaveBeenCalled();
  });

  it('« Reçu (PDF) » per paid payment, named after it, downloads the receipt; a failed payment has none', async () => {
    let finish: () => void = () => undefined;
    vi.mocked(api.downloadReceipt).mockReturnValue(new Promise<void>((r) => (finish = r)));
    render(<MesPaiementsClient />);
    const table = await screen.findByRole('table', { name: 'Paiements' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(within(rows[2]).queryByRole('button', { name: /Reçu/ })).toBeNull();
    const receipt = within(rows[0]).getByRole('button', { name: 'Reçu (PDF) du paiement du 13 décembre 2026, 15 €' });
    await userEvent.click(receipt);
    expect(api.downloadReceipt).toHaveBeenCalledWith('pay-1', 'EP-000042');
    expect(within(rows[0]).getByRole('status')).toHaveTextContent('Génération du document…');
    finish();
    await waitFor(() => expect(within(rows[0]).queryByText('Génération du document…')).toBeNull());
  });

  it('a refund settled has its own credit note (« Avoir (PDF) »), named after it; the receipt stays as it was issued', async () => {
    vi.mocked(api.downloadCreditNote).mockResolvedValue(undefined);
    render(<MesPaiementsClient />);
    const table = await screen.findByRole('table', { name: 'Paiements' });
    const row = within(table).getAllByRole('row')[4];
    await userEvent.click(within(row).getByRole('button', { name: 'Avoir (PDF) AV-000003 du 5 novembre 2026, 15 €' }));
    expect(api.downloadCreditNote).toHaveBeenCalledWith('pay-4', 'ref-4', 'AV-000003');
    expect(within(row).getByRole('button', { name: /^Reçu \(PDF\)/ })).toBeInTheDocument();
    // Fix round 2: an undone refund's credit note stays downloadable, its status said.
    const cancelled = within(row).getByRole('button', { name: 'Avoir (PDF) AV-000002 du 4 novembre 2026, 15 €, annulé' });
    expect(cancelled).toHaveTextContent('Avoir annulé (PDF)');
    await userEvent.click(cancelled);
    expect(api.downloadCreditNote).toHaveBeenLastCalledWith('pay-4', 'ref-3', 'AV-000002');
  });

  it('a receipt that cannot be made says so in the row', async () => {
    vi.mocked(api.downloadReceipt).mockRejectedValue({ statusCode: 500, message: 'Erreur réseau' });
    render(<MesPaiementsClient />);
    const table = await screen.findByRole('table', { name: 'Paiements' });
    const row = within(table).getAllByRole('row')[1];
    await userEvent.click(within(row).getByRole('button', { name: /Reçu \(PDF\)/ }));
    expect(await within(row).findByRole('alert')).toHaveTextContent("Le document n'a pas pu être généré. Réessayez.");
  });

  it('« Demander un remboursement » only where eligible: a dialog with the reason, the details, then « Demande envoyée » and the new status', async () => {
    vi.mocked(api.requestRefund).mockResolvedValue(
      pay({ status: 'refund_requested', refundable: false, refundRequest: { id: 'rr-9', reason: 'wrong_amount', details: 'Je voulais donner 10 €.', status: 'pending', decisionNote: null, createdAt: '2026-12-14T10:00:00.000Z', decidedAt: null } }),
    );
    render(<MesPaiementsClient />);
    const table = await screen.findByRole('table', { name: 'Paiements' });
    expect(within(table).getAllByRole('button', { name: /Demander un remboursement/ })).toHaveLength(1);
    await userEvent.click(within(table).getByRole('button', { name: 'Demander un remboursement du paiement du 13 décembre 2026, 15 €' }));
    const dialog = screen.getByRole('dialog', { name: 'Demander un remboursement' });
    const send = within(dialog).getByRole('button', { name: 'Envoyer la demande' });
    expect(send).toBeDisabled(); // a reason first
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Motif' }));
    await userEvent.click(screen.getByRole('option', { name: 'Montant incorrect' }));
    await userEvent.type(within(dialog).getByLabelText('Détails'), 'Je voulais donner 10 €.');
    await userEvent.click(send);
    expect(api.requestRefund).toHaveBeenCalledWith('pay-1', { reason: 'wrong_amount', details: 'Je voulais donner 10 €.' });
    expect(await screen.findByText('Demande envoyée : nous vous préviendrons de la décision.')).toHaveAttribute('role', 'status');
    expect(screen.queryByRole('dialog')).toBeNull();
    const row = within(table).getAllByRole('row')[1];
    expect(row).toHaveTextContent('Remboursement demandé');
    expect(within(row).queryByRole('button', { name: /Demander un remboursement/ })).toBeNull();
  });

  it('a refusal from the server stays in the dialog, which keeps the choice', async () => {
    vi.mocked(api.requestRefund).mockRejectedValue({ statusCode: 409, message: 'Le délai de 14 jours pour demander un remboursement est dépassé.' });
    render(<MesPaiementsClient />);
    await userEvent.click(await screen.findByRole('button', { name: /Demander un remboursement/ }));
    const dialog = screen.getByRole('dialog', { name: 'Demander un remboursement' });
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Motif' }));
    await userEvent.click(screen.getByRole('option', { name: 'Autre' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Envoyer la demande' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Le délai de 14 jours pour demander un remboursement est dépassé.');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('empty, error with « Réessayer », and « Voir plus » with the cursor', async () => {
    vi.mocked(api.getMyPayments).mockResolvedValueOnce(res([]));
    const { unmount } = render(<MesPaiementsClient />);
    expect(await screen.findByText("Aucun paiement pour l'instant.")).toBeInTheDocument();
    unmount();

    vi.mocked(api.getMyPayments).mockRejectedValueOnce({ statusCode: 404, message: 'Introuvable' }).mockResolvedValueOnce(res([pay()], 'c1')).mockResolvedValueOnce(res([pay({ id: 'pay-9', createdAt: '2026-09-01T10:00:00.000Z', paidAt: '2026-09-01T10:00:00.000Z' })]));
    render(<MesPaiementsClient />);
    await userEvent.click(await screen.findByRole('button', { name: 'Réessayer' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Voir plus' }));
    expect(api.getMyPayments).toHaveBeenLastCalledWith('c1');
    expect(await screen.findByText('1 septembre 2026')).toBeInTheDocument();
  });

  it('signed out: a way to sign in, no request', () => {
    session.account = null;
    render(<MesPaiementsClient />);
    expect(screen.getByRole('link', { name: 'Se connecter' })).toHaveAttribute('href', '/connexion?redirect=/mes-paiements');
    expect(api.getMyPayments).not.toHaveBeenCalled();
  });
});
