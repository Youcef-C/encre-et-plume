/**
 * AD-8 · Article and news management. API mocked (page.route), like ad9-contest-administration.spec.ts.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const ID = '55555555-5555-4555-8555-555555555555';

const ARTICLE = {
  id: ID, rejected: false, title: "L'atelier trames est ouvert", category: 'evenement', status: 'draft', author: { id: 's1', displayName: 'Rédaction' }, contest: null,
  publishedAt: null, scheduledAt: null, updatedAt: '2026-12-10T10:00:00.000Z', body: "Un atelier de **deux heures**.", coverImage: null, readMinutes: 1, rejectionReason: null,
  events: [{ id: 'ev1', action: 'create', actor: { id: 's1', displayName: 'Rédaction' }, createdAt: '2026-12-10T10:00:00.000Z' }],
};

async function asStaff(page: Page, role: 'admin' | 'maintainer' = 'maintainer') {
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      json: {
        id: 's1', email: 'staff@example.com', displayName: 'Staff', role, verified: false, createdAt: new Date().toISOString(), slug: 'staff', avatar: null,
        emailVerified: true, needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
      },
    }),
  );
}

test('staff list the articles with their state', async ({ page }) => {
  await asStaff(page);
  await page.route(`${API}/admin/articles?**`, (route) =>
    route.fulfill({ json: { items: [{ ...ARTICLE, status: 'scheduled', scheduledAt: '2027-01-05T09:00:00.000Z' }, { ...ARTICLE, id: 'a2', title: 'Retirée', status: 'unpublished' }], total: 2, page: 1, size: 25 } }),
  );
  await page.goto('/admin/articles');
  await expect(page.getByRole('link', { name: /L'atelier trames est ouvert/ })).toBeVisible();
  await expect(page.getByText('Dépublié')).toBeVisible();
  await expect(page.getByRole('link', { name: '＋ Nouvel article' })).toBeVisible();
});

test('staff write, preview through the server renderer, and publish', async ({ page }) => {
  await asStaff(page);
  const calls: string[] = [];
  await page.route(`${API}/admin/articles/preview`, (route) => route.fulfill({ json: { bodyHtml: '<p>Un atelier de <strong>deux heures</strong>.</p>', readMinutes: 1 } }));
  await page.route(`${API}/admin/contests?**`, (route) => route.fulfill({ json: { items: [], total: 0, page: 1, size: 100 } }));
  await page.route(`${API}/admin/articles/${ID}/publish`, (route) => {
    calls.push('publish');
    return route.fulfill({ json: { ...ARTICLE, status: 'published', publishedAt: '2026-12-14T10:00:00.000Z' } });
  });
  await page.route(`${API}/admin/articles/${ID}`, (route) => {
    if (route.request().method() === 'PATCH') calls.push('patch');
    return route.fulfill({ json: ARTICLE });
  });
  await page.goto(`/admin/articles/${ID}`);
  await expect(page.getByRole('heading', { name: "Modifier l'article" })).toBeVisible();
  await expect(page.locator('.ep-news-body strong')).toHaveText('deux heures');
  await page.getByRole('button', { name: 'Publier' }).click();
  await expect.poll(() => calls).toEqual(['patch', 'publish']);
});

test("an admin refuses an editor's pending article only with a reason", async ({ page }) => {
  await asStaff(page, 'admin');
  await page.route(`${API}/admin/contests?**`, (route) => route.fulfill({ json: { items: [], total: 0, page: 1, size: 100 } }));
  await page.route(`${API}/admin/articles/preview`, (route) => route.fulfill({ json: { bodyHtml: '', readMinutes: 1 } }));
  await page.route(`${API}/admin/articles/${ID}/reject`, (route) => route.fulfill({ json: { ...ARTICLE, rejectionReason: 'Hors sujet' } }));
  await page.route(`${API}/admin/articles/${ID}`, (route) => route.fulfill({ json: { ...ARTICLE, status: 'pending_review' } }));
  await page.goto(`/admin/articles/${ID}`);
  await page.getByRole('button', { name: 'Refuser' }).click();
  await expect(page.getByText('Indiquez le motif du refus.')).toBeVisible();
  await page.getByLabel('Motif du refus').fill('Hors sujet');
  await page.getByRole('button', { name: 'Refuser' }).click();
  await expect(page.getByText('Refusé : Hors sujet')).toBeVisible();
});

test('a verified editor sees the refusal reason on their own article and can only resend it', async ({ page }) => {
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      json: {
        id: 'e1', email: 'maison@example.com', displayName: 'Maison Kodama', role: 'editor', verified: true, createdAt: new Date().toISOString(), slug: 'kodama', avatar: null,
        emailVerified: true, needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
      },
    }),
  );
  await page.route(`${API}/editeur/contests**`, (route) => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route(`${API}/admin/articles/preview`, (route) => route.fulfill({ json: { bodyHtml: '', readMinutes: 1 } }));
  await page.route(`${API}/admin/articles/${ID}`, (route) => route.fulfill({ json: { ...ARTICLE, rejected: true, rejectionReason: 'Hors sujet', contest: { id: 'c1', title: 'Prix Kodama' } } }));
  await page.goto(`/espace-editeur/actualites/${ID}`);
  await expect(page.getByText('Refusé : Hors sujet')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Envoyer pour approbation' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Publier' })).toHaveCount(0);
});
