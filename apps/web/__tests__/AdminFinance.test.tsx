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
  adminList: vi.fn(),
  adminExportUrl: vi.fn(() => '/export'),
  getFinanceCounts: vi.fn(),
  getFinancePayment: vi.fn(),
  getFinancePayout: vi.fn(),
  downloadAdminReceipt: vi.fn(),
  refundPaymentAsAdmin: vi.fn(),
  approveRefundRequest: vi.fn(),
  denyRefundRequest: vi.fn(),
  updateFinanceDispute: vi.fn(),
  freezePayouts: vi.fn(),
  unfreezePayouts: vi.fn(),
  getFinanceUserSummary: vi.fn(),
  adjustBalance: vi.fn(),
  cancelSubscriptionAsAdmin: vi.fn(),
  getActionLogPeople: vi.fn(),
  getPayoutProjection: vi.fn(),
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
const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => nav.pathname, useSearchParams: () => new URLSearchParams(nav.search) }));

/** What `adminList` answers per path (an empty page for the others). */
const lists = vi.hoisted(() => ({}) as Record<string, unknown>);
const PATHS = { tx: '/admin/finance/transactions', refunds: '/admin/finance/refund-requests', disputes: '/admin/finance/disputes', freezes: '/admin/finance/payout-freezes', adjustments: '/admin/finance/adjustments' };
const page = <T,>(items: T[]) => ({ items, total: items.length, page: 1, size: 25 as const });
/** Opens the « Actions » menu of a table row and picks an item. */
async function pick(row: HTMLElement, name: string | RegExp) {
  await userEvent.click(within(row).getByRole('button', { name: /Actions/ }));
  await userEvent.click(await screen.findByRole('menuitem', { name }));
}
const rowsOf = async (title: string) => within(await screen.findByRole('region', { name: title })).getAllByRole('row');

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
  size: 25,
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
  api.adminExportUrl.mockReturnValue('/export');
  for (const k of Object.keys(lists)) delete lists[k];
  router.replace.mockReset();
  router.push.mockReset();
  api.adminList.mockImplementation((path: string) => Promise.resolve(lists[path] ?? page([])));
  nav.pathname = '/admin/finances';
  nav.search = '';
  lists[PATHS.tx] = TX;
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
    const rows = await rowsOf('Transactions');
    expect(rows[1]).toHaveTextContent('Don');
    expect(rows[1]).toHaveTextContent('Léa Bernard');
    expect(rows[1]).toHaveTextContent('→ Lames de Brume');
    expect(rows[1]).toHaveTextContent('20,00 €');
    expect(rows[1]).toHaveTextContent('Réussi');
    expect(rows[2]).toHaveTextContent('Encre & Plume');
    expect(rows[2]).toHaveTextContent('En cours');
    expect(rows[3]).toHaveTextContent('Versements gelés');
    const drift = await screen.findByRole('region', { name: 'Écarts de rapprochement' });
    expect(drift).toHaveTextContent('Remboursement sans trace dans le registre');
    expect(drift).toHaveTextContent('re_1, re_2');
    expect(drift).not.toHaveTextContent('Paiement encaissé sans revenu');
  });

  it('sorts on date, type, amount and status; the 90-day window is stated and no start date is sent', async () => {
    render(<TransactionsView />);
    await rowsOf('Transactions');
    expect(screen.getByText('Sans date de début : les 90 derniers jours.')).toBeInTheDocument();
    expect(api.adminList).toHaveBeenLastCalledWith(PATHS.tx, expect.objectContaining({ filters: {} }));
    for (const name of ['Date', 'Type', 'Montant', 'Statut']) expect(screen.getByRole('button', { name })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'De / À' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Montant' }));
    expect(router.replace).toHaveBeenLastCalledWith(expect.stringContaining('sort=amount'), { scroll: false });
  });

  it('the person filter comes from the URL and is always sent, never a table filter; the export is offered', async () => {
    nav.search = 'userId=u-lea&type=refund';
    render(<TransactionsView />);
    await rowsOf('Transactions');
    expect(api.adminList).toHaveBeenLastCalledWith(PATHS.tx, expect.objectContaining({ filters: { type: ['refund'], userId: ['u-lea'] } }));
    expect(screen.getByRole('link', { name: 'Voir sa fiche financière' })).toHaveAttribute('href', '/admin/finances/utilisateurs/u-lea');
    expect(screen.getByRole('link', { name: 'Exporter' })).toBeInTheDocument();
  });

  it('empty: « Aucune transaction. »', async () => {
    lists[PATHS.tx] = { ...page([]), reconciliation: null };
    render(<TransactionsView />);
    expect(await screen.findByText('Aucune transaction.')).toBeInTheDocument();
  });

  it('the drawer shows the PSP ids, the receipt, the refunds and the timeline with the admin who acted', async () => {
    render(<TransactionsView />);
    await pick((await rowsOf('Transactions'))[1], /^Détails : Don du/);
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
    await pick((await rowsOf('Transactions'))[1], /^Détails : Don du/);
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
    await pick((await rowsOf('Transactions'))[3], /^Détails : Versement du/);
    const drawer = await screen.findByRole('dialog', { name: /Versement du/ });
    expect((await within(drawer).findByText('Ajustements')).nextElementSibling).toHaveTextContent('+6,40 €');
    expect(within(drawer).getByText('Commission et TVA').nextElementSibling).toHaveTextContent('-9,60 €');
    expect(within(drawer).getByText('Net versé').nextElementSibling).toHaveTextContent('96,80 €');
  });

  it('« Rembourser »: the motif is required, the amount is capped, one idempotency key per confirmation (kept on a retry)', async () => {
    render(<TransactionsView />);
    await pick((await rowsOf('Transactions'))[1], /^Détails : Don du/);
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
    page: 1, size: 25, total: 1,
  };

  it('approves part of a request with a note; refuses another only with a motif', async () => {
    lists[PATHS.refunds] = QUEUE;
    api.approveRefundRequest.mockResolvedValue({ ...RESULT, action: 'refund_request_approved', amountCents: 1000 });
    api.denyRefundRequest.mockResolvedValue({ ...RESULT, action: 'refund_request_denied' });
    render(<RefundRequestsView />);
    const row = (await rowsOf('Demandes de remboursement'))[1];
    expect(row).toHaveTextContent('Montant incorrect');
    expect(row).toHaveTextContent('Je voulais donner 10 €.');

    await pick(row, 'Approuver la demande de Léa Bernard');
    let dialog = screen.getByRole('dialog', { name: 'Approuver le remboursement' });
    await userEvent.type(within(dialog).getByLabelText(/Montant à rembourser/), '10');
    await userEvent.type(within(dialog).getByLabelText(/Note pour la personne/), 'Accord pour 10 €');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approuver' }));
    await waitFor(() => expect(api.approveRefundRequest).toHaveBeenCalledWith('rr-1', { amountCents: 1000, note: 'Accord pour 10 €', idempotencyKey: expect.stringMatching(UUID) }));

    await pick(row, 'Refuser la demande de Léa Bernard');
    dialog = screen.getByRole('dialog', { name: 'Refuser le remboursement' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    expect(api.denyRefundRequest).not.toHaveBeenCalled();
    await userEvent.type(within(dialog).getByLabelText('Motif'), 'Contenu consulté');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    await waitFor(() => expect(api.denyRefundRequest).toHaveBeenCalledWith('rr-1', { note: 'Contenu consulté', idempotencyKey: expect.stringMatching(UUID) }));
  });

  it('round 2: a request on money the admin received offers no decision (another admin decides)', async () => {
    lists[PATHS.refunds] = { ...QUEUE, items: [{ ...QUEUE.items[0], ownMoney: true }] };
    render(<RefundRequestsView />);
    const row = (await rowsOf('Demandes de remboursement'))[1];
    await userEvent.click(within(row).getByRole('button', { name: /Actions/ }));
    expect(screen.queryByRole('menuitem', { name: /Approuver|Refuser/ })).not.toBeInTheDocument();
    expect(await screen.findByText("Votre argent : une autre personne de l'administration décide.")).toBeInTheDocument();
  });

  it('opens on the pending requests (no status sent), with sorts, filters and the export', async () => {
    lists[PATHS.refunds] = page([]);
    render(<RefundRequestsView />);
    expect(await screen.findByText('Aucune demande dans cette liste.')).toBeInTheDocument();
    expect(screen.getByText('Sans filtre de statut : les demandes en attente.')).toBeInTheDocument();
    expect(api.adminList).toHaveBeenLastCalledWith(PATHS.refunds, expect.objectContaining({ filters: {} }));
    expect(screen.getByRole('link', { name: 'Exporter' })).toBeInTheDocument();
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
    lists[PATHS.disputes] = { items: [dispute('evidence_required'), dispute('lost')], page: 1, size: 25, total: 2 };
    api.updateFinanceDispute.mockResolvedValue({ ...RESULT, action: 'dispute_updated' });
    render(<DisputesView />);
    const rows = await rowsOf('Litiges');
    expect(rows[1]).toHaveTextContent('Preuves requises');
    expect(rows[1]).toHaveTextContent('Retenu : 30,00 €');
    expect(rows[2]).toHaveTextContent('Perdu');
    expect(rows[2]).toHaveTextContent('Repris sur le solde : 30,00 €');
    await userEvent.click(within(rows[2]).getByRole('button', { name: /Actions/ }));
    expect(screen.queryByRole('menuitem', { name: /Ajouter une note/ })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Historique du litige dp_lost' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await pick(rows[1], 'Preuves envoyées, litige dp_evidence_required');
    const dialog = screen.getByRole('dialog', { name: 'Preuves envoyées' });
    await userEvent.type(within(dialog).getByLabelText('Note'), 'Preuves déposées le 15 décembre');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(api.updateFinanceDispute).toHaveBeenCalledWith('d-evidence_required', { note: 'Preuves déposées le 15 décembre', evidenceSubmitted: true, idempotencyKey: expect.stringMatching(UUID) }));
  });

  it('fix round 1: « Preuves envoyées » is the staff\'s own mark: shown beside the provider\'s status, the button gone', async () => {
    lists[PATHS.disputes] = { items: [{ ...dispute('evidence_required'), evidenceSubmittedAt: '2026-12-15T09:00:00.000Z' }], page: 1, size: 25, total: 1 };
    render(<DisputesView />);
    const row = (await rowsOf('Litiges'))[1];
    expect(row).toHaveTextContent('Preuves requises');
    expect(row).toHaveTextContent(/Preuves envoyées le/);
    await userEvent.click(within(row).getByRole('button', { name: /Actions/ }));
    expect(screen.queryByRole('menuitem', { name: /^Preuves envoyées/ })).not.toBeInTheDocument();
  });

  it('opens on the disputes still to fight (no status sent); the history opens from the row menu', async () => {
    lists[PATHS.disputes] = { items: [dispute('lost')], page: 1, size: 25, total: 1 };
    render(<DisputesView />);
    const row = (await rowsOf('Litiges'))[1];
    expect(screen.getByText('Sans filtre de statut : les litiges en cours.')).toBeInTheDocument();
    expect(api.adminList).toHaveBeenLastCalledWith(PATHS.disputes, expect.objectContaining({ filters: {} }));
    await pick(row, 'Historique du litige dp_lost');
    expect(await screen.findByRole('dialog', { name: 'Historique du litige dp_lost' })).toHaveTextContent('Litige ouvert');
  });
});

describe('AD-12 Versements', () => {
  it('frozen creators with « Réactiver »; each payout offers « Geler les versements » for its creator (motif required)', async () => {
    lists[PATHS.tx] = { ...TX, items: [{ ...TX.items[2], to: CAMILLE }] };
    api.freezePayouts.mockResolvedValue({ ...RESULT, action: 'payout_frozen' });
    render(<PayoutsView />);
    const rows = await rowsOf('Versements aux artistes');
    expect(api.adminList).toHaveBeenCalledWith(PATHS.tx, expect.objectContaining({ filters: { type: ['payout'] } }));
    await pick(rows[1], 'Geler les versements de Camille Roux');
    const dialog = screen.getByRole('dialog', { name: 'Geler les versements' });
    expect(dialog).toHaveTextContent("Ses gains continuent de s'accumuler.");
    await userEvent.type(within(dialog).getByLabelText('Motif'), 'Vérification de compte');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Geler les versements' }));
    await waitFor(() => expect(api.freezePayouts).toHaveBeenCalledWith('u-cam', { reason: 'Vérification de compte', idempotencyKey: expect.stringMatching(UUID) }));
  });

  it('the frozen creators are their own view (?vue=geles) with « Réactiver les versements »', async () => {
    nav.search = 'vue=geles';
    const freezes: PayoutFreezesResponse = page([{ id: 'u-yuki', creator: { id: 'u-yuki', displayName: 'Yuki Moreau' }, reason: 'Soupçon de fraude', frozenBy: 'Sam Roche', frozenAt: '2026-12-14T10:00:00.000Z' }]);
    lists[PATHS.freezes] = freezes;
    api.unfreezePayouts.mockResolvedValue({ ...RESULT, action: 'payout_unfrozen' });
    render(<PayoutsView />);
    const rows = await rowsOf('Versements gelés');
    expect(rows[1]).toHaveTextContent('Soupçon de fraude');
    expect(api.adminList).toHaveBeenLastCalledWith(PATHS.freezes, expect.objectContaining({ filters: {} }));
    await pick(rows[1], 'Réactiver les versements de Yuki Moreau');
    const dialog = screen.getByRole('dialog', { name: 'Réactiver les versements' });
    await userEvent.type(within(dialog).getByLabelText('Motif'), 'Vérifié');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Réactiver' }));
    await waitFor(() => expect(api.unfreezePayouts).toHaveBeenCalledWith('u-yuki', { reason: 'Vérifié', idempotencyKey: expect.stringMatching(UUID) }));
  });

  it('fix round 1: the next run\'s projection; a freeze names the payout it parked', async () => {
    lists[PATHS.tx] = { ...TX, items: [{ ...TX.items[2], to: CAMILLE }] };
    api.getPayoutProjection.mockResolvedValue({ runDate: '2027-01-01T00:00:00.000Z', payouts: 12, grossCents: 150_000, adjustmentCents: 640, netCents: 136_240, frozen: 1, inFlight: 2, belowMinimum: 5 });
    api.freezePayouts.mockResolvedValue({ ...RESULT, action: 'payout_frozen', heldPayouts: [{ id: 'po-1', netCents: 9120 }] });
    render(<PayoutsView />);
    const projection = await screen.findByRole('region', { name: 'Prochain versement automatique' });
    expect(projection).toHaveTextContent('12 versements');
    expect(projection).toHaveTextContent(/1\s362,40\s€/);
    expect(projection).toHaveTextContent('1 gelé');
    await pick((await rowsOf('Versements aux artistes'))[1], 'Geler les versements de Camille Roux');
    const dialog = screen.getByRole('dialog', { name: 'Geler les versements' });
    await userEvent.type(within(dialog).getByLabelText('Motif'), 'Contrôle');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Geler les versements' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Versement en cours suspendu : 91,20 €.');
  });

  it('fix round 1: one\'s own payout row offers no freeze (another admin must act)', async () => {
    api.getPayoutProjection.mockResolvedValue({ runDate: '2027-01-01T00:00:00.000Z', payouts: 0, grossCents: 0, adjustmentCents: 0, netCents: 0, frozen: 0, inFlight: 0, belowMinimum: 0 });
    lists[PATHS.tx] = { ...TX, items: [{ ...TX.items[2], to: CAMILLE }] };
    render(
      <SessionContext.Provider value={{ account: { id: 'u-cam', role: 'admin' } as AccountSummary, loading: false, refresh: vi.fn(), logout: vi.fn() }}>
        <PayoutsView />
      </SessionContext.Provider>,
    );
    const row = (await rowsOf('Versements aux artistes'))[1];
    await userEvent.click(within(row).getByRole('button', { name: /Actions/ }));
    expect(await screen.findByRole('menuitem', { name: /^Détails du versement/ })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /Geler les versements/ })).not.toBeInTheDocument();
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
    freeze: { id: 'u-cam', creator: { id: 'u-cam', displayName: 'Camille Roux' }, reason: 'Soupçon de fraude', frozenBy: 'Sam Roche', frozenAt: '2026-12-14T10:00:00.000Z' },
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
    lists[PATHS.adjustments] = {
      items: [
        { id: 'adj-1', creator: GONE, amountCents: -1200, reason: "Solde d'un compte supprimé", admin: 'Encre & Plume', createdAt: '2026-12-15T05:30:00.000Z' },
        { id: 'adj-2', creator: { id: 'u-lea', displayName: 'Léa Bernard' }, amountCents: 300, reason: 'Écart', admin: 'Sam Roche', createdAt: '2026-12-14T10:00:00.000Z' },
      ],
      page: 1, size: 25, total: 2,
    };
    render(<AdjustmentsView />);
    expect(await screen.findByText('Utilisateur supprimé')).toBeInTheDocument();
    noLink('Utilisateur supprimé');
    expect(screen.getByRole('link', { name: 'Léa Bernard' })).toHaveAttribute('href', '/admin/finances/utilisateurs/u-lea');
  });

  it('« Remboursements », « Litiges », « Versements » and the transaction drawer', async () => {
    lists[PATHS.refunds] = {
      items: [{ id: 'rr-9', status: 'pending', reason: 'wrong_amount', details: null, createdAt: '2026-12-12T10:00:00.000Z', decidedAt: null, decisionNote: null, decidedBy: null, requester: GONE,
        payment: { id: 'pay-9', kind: 'donation', description: 'Don', amountCents: 2000, refundedCents: 0, refundableCents: 2000, paidAt: '2026-12-10T10:00:00.000Z' }, ownMoney: false }],
      page: 1, size: 25, total: 1,
    };
    const { unmount: u1 } = render(<RefundRequestsView />);
    expect(await screen.findByText('Utilisateur supprimé')).toBeInTheDocument();
    noLink('Utilisateur supprimé');
    u1();

    lists[PATHS.disputes] = {
      items: [{ id: 'd-9', pspDisputeId: 'dp_9', status: 'received', amountCents: 3000, reason: null, dueBy: null, resolvedAt: null, createdAt: '2026-12-08T00:00:00.000Z',
        payment: { id: 'pay-9', description: 'Don', amountCents: 3000, payer: GONE }, heldCents: 3000, evidenceSubmittedAt: null, timeline: [] }],
      page: 1, size: 25, total: 1,
    };
    const { unmount: u2 } = render(<DisputesView />);
    expect(await screen.findByText('Utilisateur supprimé')).toBeInTheDocument();
    noLink('Utilisateur supprimé');
    u2();

    lists[PATHS.tx] = { ...TX, items: [{ ...TX.items[2], to: { kind: 'account', id: 'u-gone', name: 'Utilisateur supprimé', payoutsFrozen: true, deleted: true } }] };
    const { unmount: u3 } = render(<PayoutsView />);
    expect(await screen.findByText('Utilisateur supprimé')).toBeInTheDocument();
    noLink('Utilisateur supprimé');
    u3();

    nav.search = 'vue=geles';
    lists[PATHS.freezes] = page([{ id: 'u-gone', creator: GONE, reason: 'Soupçon de fraude', frozenBy: null, frozenAt: '2026-12-14T10:00:00.000Z' }]);
    const { unmount: u4 } = render(<PayoutsView />);
    expect(await screen.findByText('Utilisateur supprimé')).toBeInTheDocument();
    noLink('Utilisateur supprimé');
    u4();
    nav.search = '';

    lists[PATHS.tx] = TX;
    api.getFinancePayout.mockResolvedValue({
      transaction: { ...TX.items[2], to: { kind: 'account', id: 'u-gone', name: 'Utilisateur supprimé', payoutsFrozen: false, deleted: true } },
      payout: { id: 'po-1', periodLabel: 'Novembre 2025', periodStart: '2025-11-01T00:00:00.000Z', periodEnd: '2025-11-30T00:00:00.000Z', grossCents: 10_000, commissionCents: 800, vatCents: 160, adjustmentCents: 0, netCents: 9040, status: 'paid', requestedAt: '2025-12-01T06:00:00.000Z', paidAt: '2025-12-01T07:00:00.000Z' },
      providerRef: 'tr_1', destinationRef: null, bankFailureCode: null, timeline: [],
    });
    render(<TransactionsView />);
    await pick((await rowsOf('Transactions'))[3], /^Détails : Versement/);
    const drawer = await screen.findByRole('dialog', { name: /Versement/ });
    expect(await within(drawer).findByText('Utilisateur supprimé')).toBeInTheDocument();
    expect(within(drawer).queryByRole('link', { name: 'Utilisateur supprimé' })).not.toBeInTheDocument();
  });
});
