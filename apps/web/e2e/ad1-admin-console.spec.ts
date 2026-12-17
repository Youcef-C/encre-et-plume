/**
 * AD-1 · Admin console and role management.
 * The API is mocked (page.route), like the other UI specs: no DB writes, no role simulation.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

const USERS = {
  items: [
    { id: 'u1', displayName: 'Yuki Moreau', email: 'yuki@example.com', role: 'utilisateur', slug: 'yuki', avatarUrl: null, createdAt: '2026-01-01T00:00:00.000Z', status: 'active', emailVerified: true, publisherVerified: false, worksPublished: 0, reportsOpen: 0, sanctionTypes: [], banReason: null, bannedAt: null, suspendedUntil: null },
    { id: 'u2', displayName: 'Sam Roche', email: 'sam@example.com', role: 'admin', slug: 'sam', avatarUrl: null, createdAt: '2026-01-02T00:00:00.000Z', status: 'active', emailVerified: true, publisherVerified: false, worksPublished: 0, reportsOpen: 0, sanctionTypes: [], banReason: null, bannedAt: null, suspendedUntil: null },
  ],
  page: 1,
  size: 25,
  total: 2,
};

async function asAdmin(page: Page) {
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 'u2', email: 'sam@example.com', displayName: 'Sam Roche', role: 'admin', verified: false,
        createdAt: new Date().toISOString(), slug: 'sam', avatar: null, emailVerified: true,
        needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
      }),
    }),
  );
  await page.route(`${API}/admin/users?**`, (route) => route.fulfill({ json: USERS }));
  await page.route(`${API}/admin/users`, (route) => route.fulfill({ json: USERS }));
}

test('/admin lands on the console home with its section menu', async ({ page }) => {
  await asAdmin(page);
  await page.route(`${API}/admin/overview`, (route) =>
    route.fulfill({ json: { reportsToHandle: 4, ticketsOpen: 3, appealsPending: 0, contestsPending: 1, articlesPending: 0, editorsPending: 2, failedJobs: 0, refundRequests: 0, disputes: 0 } }),
  );
  await page.goto('/admin');
  await expect(page.getByRole('heading', { level: 1, name: 'Administration & modération' })).toBeVisible();
  // The home (the queues waiting for staff) is the landing page; the left side menu lists every section.
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole('heading', { name: 'Accueil' })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Sections de l’administration' });
  await expect(nav.getByRole('link', { name: /Signalements/ })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Utilisateurs' })).toBeVisible();
  await expect(nav.getByRole('link', { name: "Files d'attente" })).toBeVisible();
  await nav.getByRole('link', { name: 'Utilisateurs' }).click();
  await expect(page).toHaveURL(/\/admin\/utilisateurs$/);
  await expect(nav.getByRole('link', { name: 'Utilisateurs' })).toHaveAttribute('aria-current', 'page');
});

test('changing a role asks for confirmation then persists', async ({ page }) => {
  await asAdmin(page);
  let patched: unknown = null;
  await page.route(`${API}/admin/users/u1/role`, async (route) => {
    patched = route.request().postDataJSON();
    await route.fulfill({ json: { id: 'u1', role: 'maintainer' } });
  });
  await page.goto('/admin/utilisateurs');
  await page.getByRole('button', { name: 'Actions' }).first().click();
  await page.getByRole('menuitem', { name: 'Changer le rôle de Yuki Moreau' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('combobox', { name: 'Nouveau rôle de Yuki Moreau' }).click();
  await page.getByRole('option', { name: 'Rédaction' }).click();
  expect(patched).toBeNull();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmer' }).click();
  await expect.poll(() => patched).toEqual({ role: 'maintainer' });
});

test('a refused change (last admin) toasts the message', async ({ page }) => {
  await asAdmin(page);
  await page.route(`${API}/admin/users/u2/role`, (route) =>
    route.fulfill({ status: 409, json: { statusCode: 409, message: 'Impossible de retirer le dernier compte admin.' } }),
  );
  await page.goto('/admin/utilisateurs');
  await page.getByRole('button', { name: 'Actions' }).nth(1).click();
  await page.getByRole('menuitem', { name: 'Changer le rôle de Sam Roche' }).click();
  await page.getByRole('combobox', { name: 'Nouveau rôle de Sam Roche' }).click();
  await page.getByRole('option', { name: 'Membre' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmer' }).click();
  await expect(page.getByText('Impossible de retirer le dernier compte admin.')).toBeVisible();
});

test('a visitor gets the sign-in prompt, not the console', async ({ page }) => {
  await page.route('**/auth/me', (route) => route.fulfill({ status: 401, json: { statusCode: 401, message: 'Non connecté' } }));
  await page.goto('/admin/utilisateurs');
  await expect(page.getByRole('heading', { name: 'Espace réservé' })).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: 'Se connecter' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Utilisateurs' })).toHaveCount(0);
});
