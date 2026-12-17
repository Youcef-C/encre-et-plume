/**
 * AD-6 · User management and ban. The API is mocked (page.route), like the other admin specs.
 * The row menu's « Bannir » and « Lever la sanction » open the AD-6 dialogs (one person through POST /admin/users/bulk).
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

const user = (over: Record<string, unknown>) => ({
  id: 'u1', displayName: 'Yuki Moreau', email: 'yuki@example.com', role: 'utilisateur', slug: 'yuki', avatarUrl: null,
  createdAt: '2026-01-01T00:00:00.000Z', status: 'active', emailVerified: true, publisherVerified: false, worksPublished: 0, reportsOpen: 0,
  sanctionTypes: [], banReason: null, bannedAt: null, suspendedUntil: null, ...over,
});

async function asAdmin(page: Page, items: unknown[]) {
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      json: {
        id: 'u2', email: 'sam@example.com', displayName: 'Sam Roche', role: 'admin', verified: false,
        createdAt: new Date().toISOString(), slug: 'sam', avatar: null, emailVerified: true,
        needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
      },
    }),
  );
  await page.route(`${API}/admin/users**`, (route) => route.fulfill({ json: { items, page: 1, size: 25, total: items.length } }));
}

test('banning requires a reason, then posts the ban for that one person', async ({ page }) => {
  await asAdmin(page, [user({})]);
  let body: unknown = null;
  await page.route(`${API}/admin/users/bulk`, async (route) => {
    body = route.request().postDataJSON();
    await route.fulfill({ json: { done: 1, failed: [] } });
  });
  await page.goto('/admin/utilisateurs');
  await page.getByRole('button', { name: 'Actions' }).first().click();
  await page.getByRole('menuitem', { name: 'Bannir Yuki Moreau' }).click();
  const dialog = page.getByRole('dialog', { name: 'Bannir' });
  await dialog.getByRole('button', { name: 'Bannir' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Indiquez un motif');
  await dialog.getByLabel('Motif de la sanction').fill('Harcèlement répété');
  await dialog.getByRole('button', { name: 'Bannir' }).click();
  await expect.poll(() => body).toEqual({ ids: ['u1'], action: 'ban', reason: 'Harcèlement répété' });
  await expect(page.getByText('1 compte traité')).toBeVisible();
});

test('a banned account shows its status and reason and its ban can be lifted, with the consequences said', async ({ page }) => {
  await asAdmin(page, [user({ status: 'banned', banReason: 'Harcèlement', bannedAt: '2026-12-01T00:00:00.000Z', sanctionTypes: ['ban'] })]);
  await page.route(`${API}/admin/users/u1/sanctions**`, (route) =>
    route.fulfill({
      json: {
        nextCursor: null,
        items: [{ id: 's-ban', level: 'ban', reason: 'Harcèlement', startsAt: '2026-12-01T00:00:00.000Z', endsAt: null, active: true, liftedAt: null, liftReason: null, acknowledgedAt: null, appeal: null, actorName: 'Sam Roche', liftedByName: null }],
      },
    }),
  );
  let lifted: unknown = null;
  await page.route(`${API}/admin/sanctions/s-ban/lift`, async (route) => {
    lifted = route.request().postDataJSON();
    await route.fulfill({ status: 204 });
  });
  await page.goto('/admin/utilisateurs');
  await expect(page.getByText('Banni', { exact: true })).toBeVisible();
  // The status reason sits behind the « ! » info button beside the status (named after the reason).
  await expect(page.getByRole('button', { name: 'Motif : Harcèlement' })).toBeVisible();
  await page.getByRole('button', { name: 'Actions' }).first().click();
  await page.getByRole('menuitem', { name: 'Lever la sanction de Yuki Moreau' }).click();
  const dialog = page.getByRole('dialog', { name: 'Lever la sanction' });
  await expect(dialog.getByText('Lever un bannissement rétablit les contenus masqués et débloque l’adresse e-mail.')).toBeVisible();
  expect(lifted).toBeNull();
  await dialog.getByLabel('Motif de la levée').fill('Erreur de modération');
  await dialog.getByRole('button', { name: 'Lever' }).click();
  await expect.poll(() => lifted).toEqual({ reason: 'Erreur de modération' });
});

test('the status filter asks the API for banned accounts only', async ({ page }) => {
  await asAdmin(page, [user({})]);
  await page.goto('/admin/utilisateurs');
  const req = page.waitForRequest((r) => r.url().includes('/admin/users?') && r.url().includes('status=banned'));
  // The filters live in the toolbar's « Filtres » panel.
  await page.getByRole('button', { name: /^Filtres/ }).click();
  await page.getByRole('dialog', { name: 'Filtres' }).getByRole('button', { name: /^Statut/ }).click();
  await page.getByRole('listbox', { name: 'Statut' }).getByText('Banni', { exact: true }).click();
  await req;
});
