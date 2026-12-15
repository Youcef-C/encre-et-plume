/** PE-1 · Editor space access. API mocked (page.route), like the other UI specs. */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

async function asEditor(page: Page, verified: boolean) {
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      json: {
        id: 'e1', email: 'maison@example.com', displayName: 'Maison Kodama', role: 'editor', verified,
        createdAt: new Date().toISOString(), slug: 'kodama', avatar: null, emailVerified: true,
        needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
      },
    }),
  );
}

test('an unverified editor gets the verification guard and can ask', async ({ page }) => {
  await asEditor(page, false);
  await page.route(`${API}/editeur/access`, (r) => r.fulfill({ json: { verified: false, request: null } }));
  await page.route(`${API}/editeur/verification-request`, (r) =>
    r.fulfill({ json: { id: 'r1', houseName: 'Maison Kodama', website: null, message: null, status: 'pending', createdAt: new Date().toISOString(), decidedAt: null, decisionNote: null } }),
  );
  await page.goto('/espace-editeur');
  await expect(page.getByRole('heading', { name: 'Vérification en attente' })).toBeVisible();
  await page.getByLabel(/Nom de la maison/).fill('Maison Kodama');
  await page.getByRole('button', { name: 'Demander la vérification' }).click();
  await expect(page.getByText('Demande envoyée')).toBeVisible();
});

test('a pending request shows its status instead of the form', async ({ page }) => {
  await asEditor(page, false);
  await page.route(`${API}/editeur/access`, (r) =>
    r.fulfill({ json: { verified: false, request: { id: 'r1', houseName: 'Maison Kodama', website: null, message: null, status: 'pending', createdAt: new Date().toISOString(), decidedAt: null, decisionNote: null } } }),
  );
  await page.goto('/espace-editeur');
  await expect(page.getByText('Demande envoyée')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Demander la vérification' })).toHaveCount(0);
});
