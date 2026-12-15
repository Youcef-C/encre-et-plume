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
import FinanceNav from '../components/admin/finance/FinanceNav';
import { parseEuros } from '../components/admin/finance/shared';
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
    heldCents: 3000, timeline: [{ at: '2026-12-08T00:00:00.000Z', kind: 'dispute_opened', amountCents: 3000, note: 'fraudulent', actor: null }],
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
    await waitFor(() => expect(api.updateFinanceDispute).toHaveBeenCalledWith('d-evidence_required', { note: 'Preuves déposées le 15 décembre', status: 'received', idempotencyKey: expect.stringMatching(UUID) }));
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
});

describe('AD-12 Par personne', () => {
  const SUMMARY: FinanceUserSummary = {
    person: { id: 'u-cam', displayName: 'Camille Roux', email: 'camille@example.test' },
    payments: { count: 2, totalCents: 1500, refundedCents: 0 },
    donations: { count: 1, totalCents: 1000 },
    subscriptions: [{ id: 'sub-1', status: 'active', tierName: 'Mécène', priceCents: 500, recipient: 'Neon Sutra', currentPeriodEnd: '2027-01-10T00:00:00.000Z', cancelledAt: null }],
    balance: { availableCents: 4200, pendingCents: 800, currency: 'eur', nextScheduledDate: '2027-01-01T00:00:00.000Z', since: null, breakdown: { grossCents: 4200, commissionCents: 336, vatCents: 67, netCents: 3797 }, minimumCents: 1000, blocked: 'frozen' },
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
    await userEvent.type(within(dialog).getByLabelText(/Montant en euros/), '-12,50');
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

  it('an unknown person: « Compte introuvable. »', async () => {
    api.getFinanceUserSummary.mockRejectedValue({ statusCode: 404, message: 'Compte introuvable.' });
    render(<UserFinanceView id="u-x" />);
    expect(await screen.findByText('Compte introuvable.')).toBeInTheDocument();
  });
});
