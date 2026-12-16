/**
 * AD-3 · Comptes éditeurs. API mocked (page.route), like ad2-reports.spec.ts.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

const ITEM = {
  id: 'q1', accountId: 'a1', accountName: 'Mathilde Vasseur', accountEmail: 'm@kodama.fr', houseName: 'Éditions Kodama',
  website: 'https://kodama.example.fr', message: 'Collection seinen.', status: 'pending', createdAt: '2026-12-01T10:00:00.000Z',
  decidedAt: null, decidedByName: null, decisionNote: null,
};

async function asStaff(page: Page, role: 'admin' | 'maintainer') {
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      json: {
        id: 'u2', email: 'sam@example.com', displayName: 'Sam Roche', role, verified: false,
        createdAt: new Date().toISOString(), slug: 'sam', avatar: null, emailVerified: true,
        needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
      },
    }),
  );
  await page.route(`${API}/admin/reports/counts`, (route) => route.fulfill({ json: { a_traiter: 0, en_cours: 0, resolu: 0 } }));
  await page.route(`${API}/admin/editor-accounts/counts`, (route) => route.fulfill({ json: { pending: 1 } }));
  await page.route(`${API}/admin/editor-accounts?**`, (route) => route.fulfill({ json: { items: [ITEM], total: 1, page: 1, size: 25 } }));
}

test('an admin sees the tab with its badge, the callout and the pending row', async ({ page }) => {
  await asStaff(page, 'admin');
  await page.goto('/admin/comptes-editeurs');
  await expect(page.getByRole('link', { name: 'Comptes éditeurs 1 à traiter' })).toBeVisible();
  await expect(page.getByText('1 compte éditeur en attente de vérification')).toBeVisible();
  await expect(page.getByText('Éditions Kodama')).toBeVisible();
});

test('verifying asks for confirmation then sends the decision', async ({ page }) => {
  await asStaff(page, 'admin');
  let sent: unknown = null;
  await page.route(`${API}/admin/editor-accounts/q1`, (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({ json: { ...ITEM, status: 'approved' } });
  });
  await page.goto('/admin/comptes-editeurs');
  await page.getByRole('button', { name: /Actions/ }).first().click();
  await page.getByRole('menuitem', { name: 'Vérifier, Mathilde Vasseur, Éditions Kodama' }).click();
  await page.getByRole('button', { name: 'Confirmer la vérification' }).click();
  await expect.poll(() => sent).toEqual({ decision: 'verify' });
});

test('rejecting needs a reason', async ({ page }) => {
  await asStaff(page, 'admin');
  let sent: unknown = null;
  await page.route(`${API}/admin/editor-accounts/q1`, (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({ json: { ...ITEM, status: 'rejected', decisionNote: 'Site introuvable' } });
  });
  await page.goto('/admin/comptes-editeurs');
  await page.getByRole('button', { name: /Actions/ }).first().click();
  await page.getByRole('menuitem', { name: 'Rejeter, Mathilde Vasseur, Éditions Kodama' }).click();
  await page.getByRole('button', { name: 'Rejeter la demande' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveText('Indiquez le motif du rejet.');
  await page.getByLabel('Motif du rejet').fill('Site introuvable');
  await page.getByRole('button', { name: 'Rejeter la demande' }).click();
  await expect.poll(() => sent).toEqual({ decision: 'reject', reason: 'Site introuvable' });
});

test('a maintainer has no Comptes éditeurs tab', async ({ page }) => {
  await asStaff(page, 'maintainer');
  await page.goto('/admin/signalements');
  await expect(page.getByRole('link', { name: /Comptes éditeurs/ })).toHaveCount(0);
});
