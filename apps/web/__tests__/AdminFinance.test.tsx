import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  AdminRefundRequestsResponse,
  FinanceDisputesResponse,
  FinancePaymentDetail,
  FinanceTransactionsResponse,
  FinanceUserSummary,
  PayoutFreezesResponse,
} from '@encre-et-plume/shared';
import TransactionsView from '../components/admin/finance/TransactionsView';
import RefundRequestsView from '../components/admin/finance/RefundRequestsView';
import DisputesView from '../components/admin/finance/DisputesView';
import PayoutsView from '../components/admin/finance/PayoutsView';
import UserFinanceView from '../components/admin/finance/UserFinanceView';
import AdjustmentsView from '../components/admin/finance/AdjustmentsView';
import FinanceNav from '../components/admin/finance/FinanceNav';
import { newIdempotencyKey, parseEuros } from '../components/admin/finance/shared';
import { SessionContext } from '../lib/session';
import { FINANCE_SELF_ACTION_MESSAGE, type AccountSummary } from '@encre-et-plume/shared';
import { ADMIN_SECTIONS } from '../components/admin/sections';

const api = vi.hoisted(() => ({
  getFinanceTransactions: vi.fn(),
  getFinanceCounts: vi.fn(),
  getFinancePayment: vi.fn(),
  getFinancePayout: vi.fn(),
  downloadAdminReceipt: vi.fn(),
  refundPaymentAsAdmin: vi.fn(),
  getFinanceRefundRequests: vi.fn(),
  approveRefundRequest: vi.fn(),
  denyRefundRequest: vi.fn(),
  getFinanceDisputes: vi.fn(),
  updateFinanceDispute: vi.fn(),
  getPayoutFreezes: vi.fn(),
  freezePayouts: vi.fn(),
  unfreezePayouts: vi.fn(),
  getFinanceUserSummary: vi.fn(),
  adjustBalance: vi.fn(),
  cancelSubscriptionAsAdmin: vi.fn(),
  getActionLogPeople: vi.fn(),
  getPayoutProjection: vi.fn(),
  getBalanceAdjustments: vi.fn(),
}));
vi.mock('../lib/api', () => api);
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
const nav = vi.hoisted(() => ({ pathname: '/admin/finances', search: '' }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname, useSearchParams: () => new URLSearchParams(nav.search) }));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LEA = { kind: 'account' as const, id: 'u-lea', name: 'Léa Bernard', payoutsFrozen: false };
const CAMILLE = { kind: 'account' as const, id: 'u-cam', name: 'Camille Roux', payoutsFrozen: false };
const WORK = { kind: 'work' as const, id: 'w-1', name: 'Lames de Brume' };

const TX: FinanceTransactionsResponse = {
  items: [
    { id: 'pay-1', type: 'donation', status: 'succeeded', at: '2026-12-10T10:00:00.000Z', amountCents: 2000, currency: 'eur', from: LEA, to: WORK, paymentId: 'pay-1' },
    { id: 'ref-1', type: 'refund', status: 'pending', at: '2026-12-11T10:00:00.000Z', amountCents: 500, currency: 'eur', from: null, to: LEA, paymentId: 'pay-1' },
    { id: 'po-1', type: 'payout', status: 'succeeded', at: '2026-12-01T06:00:00.000Z', amountCents: 9120, currency: 'eur', from: null, to: { ...CAMILLE, payoutsFrozen: true }, paymentId: null },
  ],
  page: 1,
  pageSize: 20,
  total: 3,
  reconciliation: { at: '2026-12-15T05:00:00.000Z', drift: { earning_missing: 0, refund_missing: 2 }, ids: { refund_missing: ['re_1', 're_2'] } },
};

const DETAIL: FinancePaymentDetail = {
  transaction: TX.items[0],
  kind: 'donation',
  description: 'Don : Lames de Brume',
  refundedCents: 0,
  refundableCents: 1500,
  receiptNumber: 'EP-000042',
  providerRef: 'pi_123',
  paymentIntentRef: 'pi_123',
  refunds: [{ id: 'ref-1', amountCents: 500, status: 'pending', reason: 'admin', providerRef: null, creditNoteNumber: null, failureCode: null, createdAt: '2026-12-11T10:00:00.000Z', settledAt: null }],
  disputes: [],
  timeline: [
    { at: '2026-12-10T10:00:00.000Z', kind: 'payment_paid', amountCents: 2000, note: null, actor: null },
    { at: '2026-12-11T10:00:00.000Z', kind: 'refund_issued', amountCents: 500, note: 'Geste commercial', actor: 'Sam Roche' },
  ],
  ownMoney: false,
};

const RESULT = { id: 'audit-1', action: 'refund_issued', amountCents: 500, reason: 'x', createdAt: '2026-12-15T10:00:00.000Z', replayed: false };

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
  nav.pathname = '/admin/finances';
  nav.search = '';
  api.getFinanceTransactions.mockResolvedValue(TX);
  api.getFinanceCounts.mockResolvedValue({ refundRequests: 3, disputes: 1 });
  api.getFinancePayment.mockResolvedValue(DETAIL);
  api.refundPaymentAsAdmin.mockResolvedValue(RESULT);
});

describe('AD-12 « Finances » section', () => {
  it('is an admin-only console tab', () => {
    expect(ADMIN_SECTIONS.find((s) => s.href === '/admin/finances')).toMatchObject({ label: 'Finances', roles: ['admin'] });
  });

  it('the sub-views carry the queue counts, announced as text', async () => {
    render(<FinanceNav />);
    expect(await screen.findByRole('link', { name: 'Remboursements 3 en attente' })).toHaveAttribute('href', '/admin/finances/remboursements');
    expect(screen.getByRole('link', { name: 'Litiges 1 en cours' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Transactions' })).toHaveAttribute('aria-current', 'page');
  });

  it('fix round 1: the idempotency key falls back to a getRandomValues v4 UUID where randomUUID is missing (no secure context)', () => {
    const real = crypto.randomUUID;
    Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      const a = newIdempotencyKey();
      expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(newIdempotencyKey()).not.toBe(a);
    } finally {
      Object.defineProperty(crypto, 'randomUUID', { value: real, configurable: true });
    }
  });

  it('parses euros as typed in French, cents and sign included', () => {
    expect(parseEuros('12,5')).toBe(1250);
    expect(parseEuros('12,50 €')).toBe(1250);
    expect(parseEuros('-3', true)).toBe(-300);
    expect(parseEuros('-3')).toBeNull();
    expect(parseEuros('1,234')).toBeNull();
    expect(parseEuros('abc')).toBeNull();
  });
});

describe('AD-12 Transactions', () => {
  it('lists every kind of money movement with its parties, amount with currency and status as text, and the reconciliation drift', async () => {
    render(<TransactionsView />);
    const table = await screen.findByRole('table', { name: 'Transactions' });
    const rows = within(table).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('Don');
    expect(rows[1]).toHaveTextContent('Léa Bernard');
    expect(rows[1]).toHaveTextContent('→ Lames de Brume');
    expect(rows[1]).toHaveTextContent('20,00 €');
    expect(rows[1]).toHaveTextContent('Réussi');
    expect(rows[2]).toHaveTextContent('Encre & Plume');
    expect(rows[2]).toHaveTextContent('En cours');
    expect(rows[3]).toHaveTextContent('Versements gelés');
    const drift = screen.getByRole('region', { name: 'Écarts de rapprochement' });
    expect(drift).toHaveTextContent('Remboursement sans trace dans le registre');
    expect(drift).toHaveTextContent('re_1, re_2');
    expect(drift).not.toHaveTextContent('Paiement encaissé sans revenu');
  });

  it('fix round 1: the list opens on the last 90 days (the start date is shown and can be moved)', async () => {
    render(<TransactionsView />);
    await screen.findByRole('table', { name: 'Transactions' });
    const from = screen.getByLabelText('Du') as HTMLInputElement;
    const expected = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
    expect(from.value).toBe(expected);
    expect(api.getFinanceTransactions).toHaveBeenLastCalledWith(expect.objectContaining({ from: expect.any(String) }));
  });

  it('filters auto-apply (type), and the person filter comes from the URL', async () => {
    nav.search = 'userId=u-lea';
    render(<TransactionsView />);
    await screen.findByRole('table', { name: 'Transactions' });
    expect(api.getFinanceTransactions).toHaveBeenLastCalledWith(expect.objectContaining({ userId: 'u-lea', page: 1 }));
    expect(screen.getByRole('link', { name: 'Voir sa fiche financière' })).toHaveAttribute('href', '/admin/finances/utilisateurs/u-lea');
    await userEvent.click(screen.getByRole('combobox', { name: 'Filtrer par type' }));
    await userEvent.click(screen.getByRole('option', { name: 'Remboursement' }));
    await waitFor(() => expect(api.getFinanceTransactions).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'refund', userId: 'u-lea' })));
  });

  it('empty: « Aucune transaction. »', async () => {
    api.getFinanceTransactions.mockResolvedValue({ ...TX, items: [], total: 0, reconciliation: null });
    render(<TransactionsView />);
    expect(await screen.findByText('Aucune transaction.')).toBeInTheDocument();
  });

  it('the drawer shows the PSP ids, the receipt, the refunds and the timeline with the admin who acted', async () => {
    render(<TransactionsView />);
    await userEvent.click(await screen.findByRole('button', { name: /^Détails : Don du/ }));
    const drawer = await screen.findByRole('dialog', { name: /Don du/ });
    expect(await within(drawer).findAllByText('pi_123', { selector: 'code' })).toHaveLength(2); // the charge and its provider payment
    expect(within(drawer).getByRole('button', { name: 'Télécharger le reçu EP-000042' })).toBeInTheDocument();
    expect(within(drawer).getByRole('list', { name: 'Historique' })).toHaveTextContent('Remboursement émis');
    expect(within(drawer).getByRole('list', { name: 'Historique' })).toHaveTextContent('par Sam Roche');
    expect(within(drawer).getByText('Reste remboursable').nextElementSibling).toHaveTextContent('15,00 €');
  });

  it('round 2: the drawer of a payment the admin paid or received offers no refund', async () => {
    api.getFinancePayment.mockResolvedValue({ ...DETAIL, ownMoney: true });
    render(<TransactionsView />);
    await userEvent.click(await screen.findByRole('button', { name: /^Détails : Don du/ }));
    const drawer = await screen.findByRole('dialog', { name: /Don du/ });
    expect(await within(drawer).findByText(FINANCE_SELF_ACTION_MESSAGE)).toBeInTheDocument();
    expect(within(drawer).queryByRole('button', { name: 'Rembourser' })).not.toBeInTheDocument();
  });

  it('round 2: the payout drawer shows the adjustment, so gross minus fees plus adjustment is the net', async () => {
    api.getFinancePayout.mockResolvedValue({
      transaction: TX.items[2],
      payout: { id: 'po-1', periodLabel: 'Novembre 2026', periodStart: '2026-11-01T00:00:00.000Z', periodEnd: '2026-11-30T00:00:00.000Z', grossCents: 10_000, commissionCents: 800, vatCents: 160, adjustmentCents: 640, netCents: 9680, status: 'paid', requestedAt: '2026-12-01T06:00:00.000Z', paidAt: '2026-12-01T06:00:05.000Z' },
      providerRef: 'tr_1', destinationRef: 'acct_1', bankFailureCode: null, timeline: [],
    });
    render(<TransactionsView />);
    await userEvent.click(await screen.findByRole('button', { name: /^Détails : Versement du/ }));
    const drawer = await screen.findByRole('dialog', { name: /Versement du/ });
    expect((await within(drawer).findByText('Ajustements')).nextElementSibling).toHaveTextContent('+6,40 €');
    expect(within(drawer).getByText('Commission et TVA').nextElementSibling).toHaveTextContent('-9,60 €');
    expect(within(drawer).getByText('Net versé').nextElementSibling).toHaveTextContent('96,80 €');
  });

  it('« Rembourser »: the motif is required, the amount is capped, one idempotency key per confirmation (kept on a retry)', async () => {
    render(<TransactionsView />);
    await userEvent.click(await screen.findByRole('button', { name: /^Détails : Don du/ }));
    const drawer = await screen.findByRole('dialog', { name: /Don du/ });
    await userEvent.click(await within(drawer).findByRole('button', { name: 'Rembourser' }));
    const dialog = screen.getByRole('dialog', { name: 'Rembourser' });
    expect(dialog).toHaveTextContent('Reste remboursable : 15,00 €');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Rembourser' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Motif est obligatoire.');
    await userEvent.type(within(dialog).getByLabelText(/Montant à rembourser/), '16');
    await userEvent.type(within(dialog).getByLabelText('Motif'), 'Geste commercial');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Rembourser' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Le montant ne peut pas dépasser 15,00 €.');
    expect(api.refundPaymentAsAdmin).not.toHaveBeenCalled();

    await userEvent.clear(within(dialog).getByLabelText(/Montant à rembourser/));
    await userEvent.type(within(dialog).getByLabelText(/Montant à rembourser/), '5,00');
    api.refundPaymentAsAdmin.mockRejectedValueOnce({ statusCode: 502, message: 'Le service ne répond pas.' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Rembourser' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Le service ne répond pas.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Rembourser' }));
    await waitFor(() => expect(api.refundPaymentAsAdmin).toHaveBeenCalledTimes(2));
    const [first, second] = api.refundPaymentAsAdmin.mock.calls;
    expect(first).toEqual(['pay-1', { amountCents: 500, reason: 'Geste commercial', idempotencyKey: expect.stringMatching(UUID) }]);
    expect(second[1].idempotencyKey).toBe(first[1].idempotencyKey);
    expect(await screen.findByRole('status')).toHaveTextContent('Remboursement de 5,00 € lancé.');
  });
});

describe('AD-12 Remboursements', () => {
  const QUEUE: AdminRefundRequestsResponse = {
    items: [
      {
        id: 'rr-1', status: 'pending', reason: 'wrong_amount', details: "Je voulais donner 10 €.", createdAt: '2026-12-12T10:00:00.000Z', decidedAt: null, decisionNote: null, decidedBy: null,
        requester: { id: 'u-lea', displayName: 'Léa Bernard' },
        payment: { id: 'pay-1', kind: 'donation', description: 'Don : Lames de Brume', amountCents: 2000, refundedCents: 0, refundableCents: 2000, paidAt: '2026-12-10T10:00:00.000Z' },
        ownMoney: false,
      },
    ],
    page: 1, pageSize: 20, total: 1,
  };

  it('approves part of a request with a note; refuses another only with a motif', async () => {
    api.getFinanceRefundRequests.mockResolvedValue(QUEUE);
    api.approveRefundRequest.mockResolvedValue({ ...RESULT, action: 'refund_request_approved', amountCents: 1000 });
    api.denyRefundRequest.mockResolvedValue({ ...RESULT, action: 'refund_request_denied' });
    render(<RefundRequestsView />);
    const row = within(await screen.findByRole('table', { name: 'Demandes de remboursement' })).getAllByRole('row')[1];
    expect(row).toHaveTextContent('Montant incorrect');
    expect(row).toHaveTextContent('Je voulais donner 10 €.');

    await userEvent.click(within(row).getByRole('button', { name: 'Approuver la demande de Léa Bernard' }));
    let dialog = screen.getByRole('dialog', { name: 'Approuver le remboursement' });
    await userEvent.type(within(dialog).getByLabelText(/Montant à rembourser/), '10');
    await userEvent.type(within(dialog).getByLabelText(/Note pour la personne/), 'Accord pour 10 €');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approuver' }));
    await waitFor(() => expect(api.approveRefundRequest).toHaveBeenCalledWith('rr-1', { amountCents: 1000, note: 'Accord pour 10 €', idempotencyKey: expect.stringMatching(UUID) }));

    await userEvent.click(within(row).getByRole('button', { name: 'Refuser la demande de Léa Bernard' }));
    dialog = screen.getByRole('dialog', { name: 'Refuser le remboursement' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    expect(api.denyRefundRequest).not.toHaveBeenCalled();
    await userEvent.type(within(dialog).getByLabelText('Motif'), 'Contenu consulté');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    await waitFor(() => expect(api.denyRefundRequest).toHaveBeenCalledWith('rr-1', { note: 'Contenu consulté', idempotencyKey: expect.stringMatching(UUID) }));
  });

  it('round 2: a request on money the admin received offers no decision (another admin decides)', async () => {
    api.getFinanceRefundRequests.mockResolvedValue({ ...QUEUE, items: [{ ...QUEUE.items[0], ownMoney: true }] });
    render(<RefundRequestsView />);
    const row = within(await screen.findByRole('table', { name: 'Demandes de remboursement' })).getAllByRole('row')[1];
    expect(within(row).queryByRole('button', { name: /Approuver|Refuser/ })).not.toBeInTheDocument();
    expect(row).toHaveTextContent("Votre argent : une autre personne de l'administration décide.");
  });

  it('empty: « Aucune demande en attente. »', async () => {
    api.getFinanceRefundRequests.mockResolvedValue({ ...QUEUE, items: [], total: 0 });
    render(<RefundRequestsView />);
    expect(await screen.findByText('Aucune demande en attente.')).toBeInTheDocument();
  });
});

describe('AD-12 Litiges', () => {
  const dispute = (status: 'evidence_required' | 'lost'): FinanceDisputesResponse['items'][number] => ({
    id: `d-${status}`, pspDisputeId: `dp_${status}`, status, amountCents: 3000, reason: 'fraudulent', dueBy: '2026-12-24T00:00:00.000Z',
    resolvedAt: status === 'lost' ? '2026-12-14T00:00:00.000Z' : null, createdAt: '2026-12-08T00:00:00.000Z',
    payment: { id: 'pay-2', description: 'Don : Lames de Brume', amountCents: 3000, payer: { id: 'u-lea', displayName: 'Léa Bernard' } },
    heldCents: 3000, evidenceSubmittedAt: null, timeline: [{ at: '2026-12-08T00:00:00.000Z', kind: 'dispute_opened', amountCents: 3000, note: 'fraudulent', actor: null }],
  });

  it('statuses as text, the due date, the clawback of a lost one; « Preuves envoyées » takes a note', async () => {
    api.getFinanceDisputes.mockResolvedValue({ items: [dispute('evidence_required'), dispute('lost')], page: 1, pageSize: 20, total: 2 });
    api.updateFinanceDispute.mockResolvedValue({ ...RESULT, action: 'dispute_updated' });
    render(<DisputesView />);
    const rows = within(await screen.findByRole('table', { name: 'Litiges' })).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('Preuves requises');
    expect(rows[1]).toHaveTextContent('Retenu : 30,00 €');
    expect(rows[2]).toHaveTextContent('Perdu');
    expect(rows[2]).toHaveTextContent('Repris sur le solde : 30,00 €');
    expect(within(rows[2]).queryByRole('button', { name: 'Ajouter une note' })).not.toBeInTheDocument();
    await userEvent.click(within(rows[1]).getByRole('button', { name: 'Preuves envoyées' }));
    const dialog = screen.getByRole('dialog', { name: 'Preuves envoyées' });
    await userEvent.type(within(dialog).getByLabelText('Note'), 'Preuves déposées le 15 décembre');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(api.updateFinanceDispute).toHaveBeenCalledWith('d-evidence_required', { note: 'Preuves déposées le 15 décembre', evidenceSubmitted: true, idempotencyKey: expect.stringMatching(UUID) }));
  });

  it('fix round 1: « Preuves envoyées » is the staff\'s own mark: shown beside the provider\'s status, the button gone', async () => {
    api.getFinanceDisputes.mockResolvedValue({ items: [{ ...dispute('evidence_required'), evidenceSubmittedAt: '2026-12-15T09:00:00.000Z' }], page: 1, pageSize: 20, total: 1 });
    render(<DisputesView />);
    const row = within(await screen.findByRole('table', { name: 'Litiges' })).getAllByRole('row')[1];
    expect(row).toHaveTextContent('Preuves requises');
    expect(row).toHaveTextContent(/Preuves envoyées le/);
    expect(within(row).queryByRole('button', { name: 'Preuves envoyées' })).not.toBeInTheDocument();
  });

  it('empty: « Aucun litige en cours. »', async () => {
    api.getFinanceDisputes.mockResolvedValue({ items: [], page: 1, pageSize: 20, total: 0 });
    render(<DisputesView />);
    expect(await screen.findByText('Aucun litige en cours.')).toBeInTheDocument();
    expect(api.getFinanceDisputes).toHaveBeenCalledWith({ status: 'open', page: 1 });
  });
});

describe('AD-12 Versements', () => {
  it('frozen creators with « Réactiver »; each payout offers « Geler les versements » for its creator (motif required)', async () => {
    const freezes: PayoutFreezesResponse = { items: [{ creator: { id: 'u-yuki', displayName: 'Yuki Moreau' }, reason: 'Soupçon de fraude', frozenBy: 'Sam Roche', frozenAt: '2026-12-14T10:00:00.000Z' }], page: 1, pageSize: 20, total: 1 };
    api.getPayoutFreezes.mockResolvedValue(freezes);
    api.getFinanceTransactions.mockResolvedValue({ ...TX, items: [{ ...TX.items[2], to: CAMILLE }] });
    api.freezePayouts.mockResolvedValue({ ...RESULT, action: 'payout_frozen' });
    render(<PayoutsView />);
    expect(await screen.findByText('Soupçon de fraude')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Réactiver les versements de Yuki Moreau' })).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Geler les versements de Camille Roux' }));
    const dialog = screen.getByRole('dialog', { name: 'Geler les versements' });
    expect(dialog).toHaveTextContent("Ses gains continuent de s'accumuler.");
    await userEvent.type(within(dialog).getByLabelText('Motif'), 'Vérification de compte');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Geler les versements' }));
    await waitFor(() => expect(api.freezePayouts).toHaveBeenCalledWith('u-cam', { reason: 'Vérification de compte', idempotencyKey: expect.stringMatching(UUID) }));
    expect(api.getFinanceTransactions).toHaveBeenCalledWith(expect.objectContaining({ type: 'payout' }));
  });

  it('fix round 1: the next run\'s projection; a freeze names the payout it parked', async () => {
    api.getPayoutFreezes.mockResolvedValue({ items: [], page: 1, pageSize: 20, total: 0 });
    api.getFinanceTransactions.mockResolvedValue({ ...TX, items: [{ ...TX.items[2], to: CAMILLE }] });
    api.getPayoutProjection.mockResolvedValue({ runDate: '2027-01-01T00:00:00.000Z', payouts: 12, grossCents: 150_000, adjustmentCents: 640, netCents: 136_240, frozen: 1, inFlight: 2, belowMinimum: 5 });
    api.freezePayouts.mockResolvedValue({ ...RESULT, action: 'payout_frozen', heldPayouts: [{ id: 'po-1', netCents: 9120 }] });
    render(<PayoutsView />);
    const projection = await screen.findByRole('region', { name: 'Prochain versement automatique' });
    expect(projection).toHaveTextContent('12 versements');
    expect(projection).toHaveTextContent(/1\s362,40\s€/);
    expect(projection).toHaveTextContent('1 gelé');
    await userEvent.click(await screen.findByRole('button', { name: 'Geler les versements de Camille Roux' }));
    const dialog = screen.getByRole('dialog', { name: 'Geler les versements' });
    await userEvent.type(within(dialog).getByLabelText('Motif'), 'Contrôle');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Geler les versements' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Versement en cours suspendu : 91,20 €.');
  });

  it('fix round 1: one\'s own payout row offers no freeze (another admin must act)', async () => {
    api.getPayoutFreezes.mockResolvedValue({ items: [], page: 1, pageSize: 20, total: 0 });
    api.getPayoutProjection.mockResolvedValue({ runDate: '2027-01-01T00:00:00.000Z', payouts: 0, grossCents: 0, adjustmentCents: 0, netCents: 0, frozen: 0, inFlight: 0, belowMinimum: 0 });
    api.getFinanceTransactions.mockResolvedValue({ ...TX, items: [{ ...TX.items[2], to: CAMILLE }] });
    render(
      <SessionContext.Provider value={{ account: { id: 'u-cam', role: 'admin' } as AccountSummary, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
        <PayoutsView />
      </SessionContext.Provider>,
    );
    await screen.findByRole('table', { name: 'Versements aux artistes' });
    expect(screen.queryByRole('button', { name: 'Geler les versements de Camille Roux' })).not.toBeInTheDocument();
  });
});

describe('AD-12 Par personne', () => {
  const SUMMARY: FinanceUserSummary = {
    person: { id: 'u-cam', displayName: 'Camille Roux', email: 'camille@example.test' },
    payments: { count: 2, totalCents: 1500, refundedCents: 0 },
    donations: { count: 1, totalCents: 1000 },
    subscriptions: [{ id: 'sub-1', status: 'active', tierName: 'Mécène', priceCents: 500, recipient: 'Neon Sutra', currentPeriodEnd: '2027-01-10T00:00:00.000Z', cancelledAt: null }],
    balance: { availableCents: 4200, pendingCents: 800, currency: 'eur', nextScheduledDate: '2027-01-01T00:00:00.000Z', since: null, breakdown: { grossCents: 4200, commissionCents: 336, vatCents: 67, adjustmentCents: 0, netCents: 3797 }, minimumCents: 1000, blocked: 'frozen' },
    payouts: [],
    method: { ibanMasked: '····4471', verified: true },
    freeze: { creator: { id: 'u-cam', displayName: 'Camille Roux' }, reason: 'Soupçon de fraude', frozenBy: 'Sam Roche', frozenAt: '2026-12-14T10:00:00.000Z' },
    adjustments: [],
    timeline: [{ at: '2026-12-14T10:00:00.000Z', kind: 'payout_frozen', amountCents: null, note: 'Soupçon de fraude', actor: 'Sam Roche' }],
  };

  it('the IBAN masked, the freeze and who froze, the balance; a negative adjustment; a subscription cancelled with a motif', async () => {
    api.getFinanceUserSummary.mockResolvedValue(SUMMARY);
    api.adjustBalance.mockResolvedValue({ ...RESULT, action: 'balance_adjusted', amountCents: -1250 });
    api.cancelSubscriptionAsAdmin.mockResolvedValue({ ...RESULT, action: 'subscription_cancelled_by_staff' });
    render(<UserFinanceView id="u-cam" />);
    expect(await screen.findByText(/IBAN ····4471/)).toBeInTheDocument();
    expect(screen.getAllByText('Versements gelés').length).toBeGreaterThan(0);
    expect(screen.getByText(/Gelés : Soupçon de fraude/)).toBeInTheDocument();
    expect(screen.getByRole('list', { name: "Actions de l'administration sur l'argent de Camille Roux" })).toHaveTextContent('par Sam Roche');
    expect(screen.getByRole('button', { name: 'Réactiver' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Ajuster le solde' }));
    let dialog = screen.getByRole('dialog', { name: 'Ajuster le solde' });
    expect(dialog).toHaveTextContent("versé tel quel, sans commission ni TVA");
    await userEvent.type(within(dialog).getByLabelText(/Montant en euros/), '-12,50');
    expect(dialog).toHaveTextContent('Nouveau solde disponible : 29,50 €'); // 42,00 − 12,50
    await userEvent.type(within(dialog).getByLabelText('Motif'), 'Trop-perçu de novembre');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Ajuster le solde' }));
    await waitFor(() => expect(api.adjustBalance).toHaveBeenCalledWith('u-cam', { amountCents: -1250, reason: 'Trop-perçu de novembre', idempotencyKey: expect.stringMatching(UUID) }));

    await userEvent.click(await screen.findByRole('button', { name: "Résilier l'abonnement à Neon Sutra" }));
    dialog = screen.getByRole('dialog', { name: "Résilier l'abonnement" });
    expect(dialog).toHaveTextContent("Rien n'est remboursé.");
    await userEvent.type(within(dialog).getByLabelText('Motif'), "Perte d'accès au compte");
    await userEvent.click(within(dialog).getByRole('button', { name: 'Résilier' }));
    await waitFor(() => expect(api.cancelSubscriptionAsAdmin).toHaveBeenCalledWith('sub-1', { reason: "Perte d'accès au compte", idempotencyKey: expect.stringMatching(UUID) }));
  });

  it('fix round 1: on one\'s own summary no money action is offered (another admin must act)', async () => {
    api.getFinanceUserSummary.mockResolvedValue(SUMMARY);
    render(
      <SessionContext.Provider value={{ account: { id: 'u-cam', role: 'admin' } as AccountSummary, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
        <UserFinanceView id="u-cam" />
      </SessionContext.Provider>,
    );
    expect(await screen.findByText(/IBAN ····4471/)).toBeInTheDocument();
    for (const name of ['Réactiver', 'Geler les versements', 'Ajuster le solde', "Résilier l'abonnement à Neon Sutra"]) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(screen.getByText(FINANCE_SELF_ACTION_MESSAGE)).toBeInTheDocument();
  });

  it('an unknown person: « Compte introuvable. »', async () => {
    api.getFinanceUserSummary.mockRejectedValue({ statusCode: 404, message: 'Compte introuvable.' });
    render(<UserFinanceView id="u-x" />);
    expect(await screen.findByText('Compte introuvable.')).toBeInTheDocument();
  });
});

describe('F-14: an erased account in a finance row is plain text (it has no financial summary)', () => {
  const GONE = { id: 'u-gone', displayName: 'Utilisateur supprimé', deleted: true as const };
  const noLink = (name: string) => expect(screen.queryByRole('link', { name })).not.toBeInTheDocument();

  it('« Ajustements »: the erased creator is text, a live one a link', async () => {
    api.getBalanceAdjustments.mockResolvedValue({
      items: [
        { id: 'adj-1', creator: GONE, amountCents: -1200, reason: "Solde d'un compte supprimé", admin: 'Encre & Plume', createdAt: '2026-12-15T05:30:00.000Z' },
        { id: 'adj-2', creator: { id: 'u-lea', displayName: 'Léa Bernard' }, amountCents: 300, reason: 'Écart', admin: 'Sam Roche', createdAt: '2026-12-14T10:00:00.000Z' },
      ],
      page: 1, pageSize: 20, total: 2,
    });
    render(<AdjustmentsView />);
    expect(await screen.findByText('Utilisateur supprimé')).toBeInTheDocument();
    noLink('Utilisateur supprimé');
    expect(screen.getByRole('link', { name: 'Léa Bernard' })).toHaveAttribute('href', '/admin/finances/utilisateurs/u-lea');
  });

  it('« Remboursements », « Litiges », « Versements » and the transaction drawer', async () => {
    api.getFinanceRefundRequests.mockResolvedValue({
      items: [{ id: 'rr-9', status: 'pending', reason: 'wrong_amount', details: null, createdAt: '2026-12-12T10:00:00.000Z', decidedAt: null, decisionNote: null, decidedBy: null, requester: GONE,
        payment: { id: 'pay-9', kind: 'donation', description: 'Don', amountCents: 2000, refundedCents: 0, refundableCents: 2000, paidAt: '2026-12-10T10:00:00.000Z' }, ownMoney: false }],
      page: 1, pageSize: 20, total: 1,
    });
    const { unmount: u1 } = render(<RefundRequestsView />);
    expect(await screen.findByText('Utilisateur supprimé')).toBeInTheDocument();
    noLink('Utilisateur supprimé');
    u1();

    api.getFinanceDisputes.mockResolvedValue({
      items: [{ id: 'd-9', pspDisputeId: 'dp_9', status: 'received', amountCents: 3000, reason: null, dueBy: null, resolvedAt: null, createdAt: '2026-12-08T00:00:00.000Z',
        payment: { id: 'pay-9', description: 'Don', amountCents: 3000, payer: GONE }, heldCents: 3000, evidenceSubmittedAt: null, timeline: [] }],
      page: 1, pageSize: 20, total: 1,
    });
    const { unmount: u2 } = render(<DisputesView />);
    expect(await screen.findByText('Utilisateur supprimé')).toBeInTheDocument();
    noLink('Utilisateur supprimé');
    u2();

    api.getPayoutFreezes.mockResolvedValue({ items: [{ creator: GONE, reason: 'Soupçon de fraude', frozenBy: null, frozenAt: '2026-12-14T10:00:00.000Z' }], page: 1, pageSize: 20, total: 1 });
    api.getFinanceTransactions.mockResolvedValue({ ...TX, items: [{ ...TX.items[2], to: { kind: 'account', id: 'u-gone', name: 'Utilisateur supprimé', payoutsFrozen: true, deleted: true } }] });
    const { unmount: u3 } = render(<PayoutsView />);
    expect(await screen.findAllByText('Utilisateur supprimé')).toHaveLength(2); // the freeze and the payout row
    noLink('Utilisateur supprimé');
    u3();

    api.getFinanceTransactions.mockResolvedValue(TX);
    api.getFinancePayout.mockResolvedValue({
      transaction: { ...TX.items[2], to: { kind: 'account', id: 'u-gone', name: 'Utilisateur supprimé', payoutsFrozen: false, deleted: true } },
      payout: { id: 'po-1', periodLabel: 'Novembre 2025', periodStart: '2025-11-01T00:00:00.000Z', periodEnd: '2025-11-30T00:00:00.000Z', grossCents: 10_000, commissionCents: 800, vatCents: 160, adjustmentCents: 0, netCents: 9040, status: 'paid', requestedAt: '2025-12-01T06:00:00.000Z', paidAt: '2025-12-01T07:00:00.000Z' },
      providerRef: 'tr_1', destinationRef: null, bankFailureCode: null, timeline: [],
    });
    render(<TransactionsView />);
    await userEvent.click(await screen.findByRole('button', { name: /^Détails : Versement/ }));
    const drawer = await screen.findByRole('dialog', { name: /Versement/ });
    expect(await within(drawer).findByText('Utilisateur supprimé')).toBeInTheDocument();
    expect(within(drawer).queryByRole('link', { name: 'Utilisateur supprimé' })).not.toBeInTheDocument();
  });
});
