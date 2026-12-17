/**
 * AD-12 · « Finances » (admin console). The API is mocked (page.route), like the AD-1 console spec: the money paths
 * (idempotent actions, the freeze, the adjustment in the balance, the audit mirrored into AD-10) are
 * admin-finance.integration.spec.ts's on a real Postgres, and the admin-only boundary is
 * admin-finance.controller.spec.ts's (every route refuses a maintainer). This suite checks the screens: the tab is
 * the admin's only, the sub-views, the drawer, a confirmed refund with its motif and idempotency key, the refund
 * queue, and the widths.
 *
 * Split-test convention (CLAUDE.md): this spec + the auth/nav smoke only.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const me = (role: 'admin' | 'maintainer') => ({
  id: 'u-admin', email: 'sam@example.com', displayName: 'Sam Roche', role, verified: false,
  createdAt: new Date().toISOString(), slug: 'sam', avatar: null, emailVerified: true,
  needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
});

const LEA = { kind: 'account', id: 'u-lea', name: 'Léa Bernard', payoutsFrozen: false };
const TRANSACTIONS = {
  items: [
    { id: 'pay-1', type: 'donation', status: 'succeeded', at: '2026-12-10T10:00:00.000Z', amountCents: 2000, currency: 'eur', from: LEA, to: { kind: 'work', id: 'w-1', name: 'Lames de Brume' }, paymentId: 'pay-1' },
    { id: 'po-1', type: 'payout', status: 'pending', at: '2026-12-01T06:00:00.000Z', amountCents: 9120, currency: 'eur', from: null, to: { kind: 'account', id: 'u-cam', name: 'Camille Roux', payoutsFrozen: false }, paymentId: null },
  ],
  page: 1,
  size: 25,
  total: 2,
  reconciliation: null,
};
const PAYMENT = {
  transaction: TRANSACTIONS.items[0],
  kind: 'donation',
  description: 'Don : Lames de Brume',
  refundedCents: 0,
  refundableCents: 2000,
  receiptNumber: 'EP-000042',
  providerRef: 'pi_seed_1',
  paymentIntentRef: null,
  refunds: [],
  disputes: [],
  timeline: [{ at: '2026-12-10T10:00:00.000Z', kind: 'payment_paid', amountCents: 2000, note: null, actor: null }],
};
const REQUESTS = {
  items: [
    {
      id: 'rr-1', status: 'pending', reason: 'wrong_amount', details: "Je voulais donner 10 €, j'ai saisi 20 € par erreur.", createdAt: '2026-12-12T10:00:00.000Z',
      decidedAt: null, decisionNote: null, decidedBy: null, requester: { id: 'u-lea', displayName: 'Léa Bernard' },
      payment: { id: 'pay-1', kind: 'donation', description: 'Don : Lames de Brume', amountCents: 2000, refundedCents: 0, refundableCents: 2000, paidAt: '2026-12-10T10:00:00.000Z' },
    },
  ],
  page: 1,
  size: 25,
  total: 1,
};
const RESULT = { id: 'audit-1', action: 'refund_issued', amountCents: 500, reason: 'Geste commercial', createdAt: new Date().toISOString(), replayed: false };

async function as(page: Page, role: 'admin' | 'maintainer') {
  await page.route('**/auth/me', (route) => route.fulfill({ json: me(role) }));
  await page.route(`${API}/admin/reports/counts**`, (route) => route.fulfill({ json: { a_traiter: 0, en_cours: 0, resolu: 0 } }));
  await page.route(`${API}/admin/editor-accounts/counts**`, (route) => route.fulfill({ json: { pending: 0 } }));
  await page.route(`${API}/admin/finance/counts`, (route) => route.fulfill({ json: { refundRequests: 1, disputes: 0 } }));
  await page.route(`${API}/admin/finance/transactions**`, (route) => route.fulfill({ json: TRANSACTIONS }));
  await page.route(`${API}/admin/finance/payments/pay-1`, (route) => route.fulfill({ json: PAYMENT }));
  await page.route(`${API}/admin/finance/refund-requests?**`, (route) => route.fulfill({ json: REQUESTS }));
  await page.route(`${API}/admin/finance/refund-requests`, (route) => route.fulfill({ json: REQUESTS }));
}

function noHorizontalOverflow(page: Page) {
  return page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth + 1);
}

test('AD12-E1 the « Finances » tab is the admin\'s: a maintainer sees neither the tab nor the section', async ({ page }) => {
  await as(page, 'maintainer');
  await page.goto('/admin/signalements');
  await expect(page.getByRole('navigation', { name: 'Sections de la modération' })).toBeVisible(); // Task 23: a maintainer's /admin is the moderation panel
  await expect(page.getByRole('link', { name: 'Finances' })).toHaveCount(0);
  await page.goto('/admin/finances');
  await expect(page.getByRole('heading', { name: 'Finances' })).toHaveCount(0);
});

test('AD12-E2 an admin opens « Finances »: the transactions, the sub-views with the queue counts', async ({ page }) => {
  await as(page, 'admin');
  await page.goto('/admin/signalements');
  await page.getByRole('link', { name: 'Finances' }).click();
  await expect(page).toHaveURL(/\/admin\/finances$/);
  await expect(page.getByRole('heading', { level: 2, name: 'Finances' })).toBeVisible();
  const sub = page.getByRole('navigation', { name: 'Finances' });
  await expect(sub.getByRole('link', { name: 'Transactions' })).toHaveAttribute('aria-current', 'page');
  await expect(sub.getByRole('link', { name: 'Remboursements 1 en attente' })).toBeVisible();
  const rows = page.getByRole('region', { name: 'Transactions' }).getByRole('row');
  await expect(rows.nth(1)).toContainText('Léa Bernard');
  await expect(rows.nth(1)).toContainText('20,00 €');
  await expect(rows.nth(1)).toContainText('Réussi');
  await expect(rows.nth(2)).toContainText('Versement');
  await expect(rows.nth(2)).toContainText('En cours');
});

test('AD12-E3 the drawer, then « Rembourser »: the motif is required, the amount restated, one idempotency key', async ({ page }) => {
  await as(page, 'admin');
  let sent: Record<string, unknown> | null = null;
  await page.route(`${API}/admin/finance/payments/pay-1/refund`, async (route) => {
    sent = route.request().postDataJSON();
    await route.fulfill({ json: RESULT });
  });
  await page.goto('/admin/finances');
  await page.getByRole('region', { name: 'Transactions' }).getByRole('row').nth(1).getByRole('button', { name: /Actions/ }).click();
  await page.getByRole('menuitem', { name: /^Détails : Don du/ }).click();
  const drawer = page.getByRole('dialog', { name: /Don du/ });
  await expect(drawer.getByText('pi_seed_1')).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Télécharger le reçu EP-000042' })).toBeVisible();
  await drawer.getByRole('button', { name: 'Rembourser' }).click();
  const dialog = page.getByRole('dialog', { name: 'Rembourser' });
  await expect(dialog).toContainText('payé 20,00 €');
  await dialog.getByRole('button', { name: 'Rembourser' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Motif est obligatoire.');
  expect(sent).toBeNull();
  await dialog.getByLabel(/Montant à rembourser/).fill('5,00');
  await dialog.getByLabel('Motif').fill('Geste commercial');
  await dialog.getByRole('button', { name: 'Rembourser' }).click();
  await expect.poll(() => sent).toMatchObject({ amountCents: 500, reason: 'Geste commercial' });
  expect(String(sent!['idempotencyKey'])).toMatch(UUID);
  await expect(page.getByRole('status').filter({ hasText: 'Remboursement de 5,00 € lancé.' })).toBeVisible();
});

test('AD12-E4 « Remboursements »: a pending request approved for part of its amount', async ({ page }) => {
  await as(page, 'admin');
  let sent: Record<string, unknown> | null = null;
  await page.route(`${API}/admin/finance/refund-requests/rr-1/approve`, async (route) => {
    sent = route.request().postDataJSON();
    await route.fulfill({ json: { ...RESULT, action: 'refund_request_approved', amountCents: 1000 } });
  });
  await page.goto('/admin/finances/remboursements');
  const row = page.getByRole('region', { name: 'Demandes de remboursement' }).getByRole('row').nth(1);
  await expect(row).toContainText('Montant incorrect');
  await row.getByRole('button', { name: /Actions/ }).click();
  await page.getByRole('menuitem', { name: 'Approuver la demande de Léa Bernard' }).click();
  const dialog = page.getByRole('dialog', { name: 'Approuver le remboursement' });
  await dialog.getByLabel(/Montant à rembourser/).fill('10');
  await dialog.getByRole('button', { name: 'Approuver' }).click();
  await expect.poll(() => sent).toMatchObject({ amountCents: 1000 });
});

for (const width of [375, 768, 1280]) {
  test(`AD12-E5 no horizontal overflow at ${width}px; tap targets at least 44px below 1024px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await as(page, 'admin');
    await page.goto('/admin/finances');
    await expect(page.getByRole('region', { name: 'Transactions' })).toBeVisible();
    expect(await noHorizontalOverflow(page)).toBe(true);
    const box = await page.getByRole('region', { name: 'Transactions' }).getByRole('row').nth(1).getByRole('button', { name: /Actions/ }).boundingBox();
    if (width < 1024) expect(box!.height).toBeGreaterThanOrEqual(44); // 1280px keeps the dense rows
  });
}

test('AD12-E6 no self-service: on one\'s own financial summary no money action is offered', async ({ page }) => {
  await as(page, 'admin');
  await page.route(`${API}/admin/finance/users/u-admin/summary`, (route) =>
    route.fulfill({
      json: {
        person: { id: 'u-admin', displayName: 'Sam Roche', email: 'sam@example.com' },
        payments: { count: 0, totalCents: 0, refundedCents: 0 },
        donations: { count: 0, totalCents: 0 },
        subscriptions: [],
        balance: { availableCents: 0, pendingCents: 0, currency: 'eur', nextScheduledDate: '2027-01-01T00:00:00.000Z', since: null, breakdown: { grossCents: 0, commissionCents: 0, vatCents: 0, adjustmentCents: 0, netCents: 0 }, minimumCents: 1000, blocked: 'no_method' },
        payouts: [],
        method: null,
        freeze: null,
        adjustments: [],
        timeline: [],
      },
    }),
  );
  await page.goto('/admin/finances/utilisateurs/u-admin');
  await expect(page.getByText("Cette action concerne votre propre argent : une autre personne de l'administration doit s'en charger.")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ajuster le solde' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Geler les versements' })).toHaveCount(0);
});
