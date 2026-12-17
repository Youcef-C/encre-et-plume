/**
 * PE-7 · Modération (was Rédaction). API mocked (page.route), like ad7-platform-stats.spec.ts. Not run by the stream (shared ports).
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const OVERVIEW = { reportsQueued: 4, worksPublic: 87, worksNewThisWeek: 6, worksRevoked: 2 };

async function as(page: Page, role: 'maintainer' | 'utilisateur') {
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      json: {
        id: 'u2', email: 'sam@example.com', displayName: 'Sam Roche', role, verified: false,
        createdAt: new Date().toISOString(), slug: 'sam', avatar: null, emailVerified: true,
        needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
      },
    }),
  );
  await page.route(`${API}/redaction/overview`, (route) => route.fulfill({ json: OVERVIEW }));
}

test('a maintainer reads the desk and reaches the moderation consoles', async ({ page }) => {
  await as(page, 'maintainer');
  await page.goto('/espace-redaction');
  // Task 23: the shared side panel carries the h1; the desk is the space's « Accueil ».
  await expect(page.getByRole('heading', { level: 1, name: 'Modération' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Accueil' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Sections de la modération' })).toBeVisible();
  const figures = page.getByLabel('Chiffres de la modération');
  await expect(figures.getByText('Signalements à traiter')).toBeVisible();
  await expect(figures.getByText('87')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Outils de la modération' }).getByRole('link', { name: /Signalements/ })).toHaveAttribute('href', '/admin/signalements');
});

test('another role gets the not-found page, not the desk', async ({ page }) => {
  await as(page, 'utilisateur');
  await page.goto('/espace-redaction');
  await expect(page.getByRole('heading', { name: 'Modération' })).toHaveCount(0);
});

test('an API failure shows a retry', async ({ page }) => {
  await as(page, 'maintainer');
  await page.route(`${API}/redaction/overview`, (route) => route.fulfill({ status: 403, json: { statusCode: 403 } }));
  await page.goto('/espace-redaction');
  await expect(page.getByRole('button', { name: 'Réessayer' })).toBeVisible();
});
