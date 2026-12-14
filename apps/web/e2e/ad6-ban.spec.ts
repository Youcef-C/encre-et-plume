/**
 * AD-6 · User management and ban. The API is mocked (page.route), like the other admin specs.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

const user = (over: Record<string, unknown>) => ({
  id: 'u1', displayName: 'Yuki Moreau', email: 'yuki@example.com', role: 'utilisateur', slug: 'yuki',
  createdAt: '2026-01-01T00:00:00.000Z', status: 'active', banReason: null, bannedAt: null, suspendedUntil: null, ...over,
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
  await page.route(`${API}/admin/users?**`, (route) => route.fulfill({ json: { items, page: 1, pageSize: 20, total: items.length } }));
}

test('banning requires a reason, then posts the ban with the profile context', async ({ page }) => {
  await asAdmin(page, [user({})]);
  let body: unknown = null;
  await page.route(`${API}/admin/users/u1/ban`, async (route) => {
    body = route.request().postDataJSON();
    await route.fulfill({ status: 204 });
  });
  await page.goto('/admin/utilisateurs');
  await page.getByRole('button', { name: 'Sanctionner Yuki Moreau' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sanctionner ce compte' });
  await dialog.getByRole('combobox', { name: 'Niveau de sanction' }).click();
  await page.getByRole('option', { name: 'Bannissement définitif' }).click();
  await dialog.getByRole('button', { name: 'Bannir' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Indiquez le motif');
  await dialog.getByLabel('Motif de la sanction').fill('Harcèlement répété');
  await dialog.getByRole('button', { name: 'Bannir' }).click();
  await expect.poll(() => body).toEqual({ reason: 'Harcèlement répété', sourceContext: 'profil', sourceId: 'u1' });
  await expect(page.getByText('Le compte de Yuki Moreau est banni.')).toBeVisible();
});

test('a banned account shows its status and reason and can be unbanned after a confirmation', async ({ page }) => {
  await asAdmin(page, [user({ status: 'banned', banReason: 'Harcèlement', bannedAt: '2026-12-01T00:00:00.000Z' })]);
  let unbanned = false;
  await page.route(`${API}/admin/users/u1/unban`, async (route) => {
    unbanned = true;
    await route.fulfill({ status: 204 });
  });
  await page.goto('/admin/utilisateurs');
  await expect(page.getByText('Banni', { exact: true })).toBeVisible();
  await expect(page.getByText('Harcèlement')).toBeVisible();
  await page.getByRole('button', { name: 'Débannir Yuki Moreau' }).click();
  expect(unbanned).toBe(false);
  await page.getByRole('alertdialog').getByRole('button', { name: 'Débannir' }).click();
  await expect.poll(() => unbanned).toBe(true);
});

test('the status filter asks the API for banned accounts only', async ({ page }) => {
  await asAdmin(page, [user({})]);
  await page.goto('/admin/utilisateurs');
  const req = page.waitForRequest((r) => r.url().includes('/admin/users?') && r.url().includes('status=banned'));
  await page.getByRole('combobox', { name: 'Filtrer par statut' }).click();
  await page.getByRole('option', { name: 'Banni' }).click();
  await req;
});
