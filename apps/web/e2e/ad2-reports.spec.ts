/**
 * AD-2 · Signalements. API mocked (page.route), like ad1-admin-console.spec.ts.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

const ITEM = { id: 'r1', targetType: 'work', targetTitle: 'Néon Sutra', targetOwnerName: 'Aya', reason: 'spam', status: 'queued', createdAt: '2026-12-01T10:00:00.000Z' };
const DETAIL = { ...ITEM, targetId: 'w1', targetPath: '/oeuvre/neon-sutra', details: 'Pub répétée', reporterName: 'Sam', resolvedByName: null, resolvedAt: null, resolutionNote: null, history: [] };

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
  await page.route(`${API}/admin/reports/counts`, (route) => route.fulfill({ json: { a_traiter: 1, en_cours: 0, resolu: 0 } }));
  await page.route(`${API}/admin/reports?**`, (route) => route.fulfill({ json: { items: [ITEM], total: 1, page: 1, pageSize: 20 } }));
  await page.route(`${API}/admin/reports/r1`, async (route) => {
    if (route.request().method() === 'PATCH') return route.fulfill({ json: { ...DETAIL, status: 'reviewing' } });
    return route.fulfill({ json: DETAIL });
  });
}

test('a maintainer lands on Signalements, with the badge and without admin-only tabs', async ({ page }) => {
  await asStaff(page, 'maintainer');
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/admin\/signalements$/);
  await expect(page.getByRole('link', { name: /Signalements/ })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('link', { name: 'Signalements 1 à traiter' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Utilisateurs' })).toHaveCount(0);
  await page.goto('/admin/utilisateurs');
  await expect(page.getByRole('heading', { name: /page introuvable/i })).toBeVisible();
});

test('examine a report and take it up', async ({ page }) => {
  await asStaff(page, 'admin');
  let patched: unknown = null;
  await page.route(`${API}/admin/reports/r1`, async (route) => {
    if (route.request().method() === 'PATCH') {
      patched = route.request().postDataJSON();
      return route.fulfill({ json: { ...DETAIL, status: 'reviewing' } });
    }
    return route.fulfill({ json: DETAIL });
  });
  await page.goto('/admin/signalements');
  await expect(page.getByRole('cell', { name: /Néon Sutra/ })).toBeVisible();
  await page.getByRole('button', { name: /Examiner, Œuvre « Néon Sutra »/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Examiner le signalement' });
  await expect(dialog.getByRole('link', { name: /Néon Sutra/ })).toHaveAttribute('href', '/oeuvre/neon-sutra');
  await dialog.getByRole('button', { name: 'Marquer comme traité' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByRole('button', { name: 'Prendre en charge' }).click();
  await expect.poll(() => patched).toEqual({ action: 'claim' });
});
