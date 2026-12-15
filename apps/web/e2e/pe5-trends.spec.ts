/**
 * PE-5 · Tendances. API mocked (page.route), like pe3-shortlist.spec.ts.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

const TRENDS = {
  window: 30,
  risingGenres: [{ genre: 'Seinen', momentum: 24, reads: 1200, isNew: false }],
  acceleratingTitles: [{ workId: 'w1', slug: 'les-marees', title: 'Les Marées', genre: 'Seinen', acceleration: 58, reads: 340, isNew: false }],
};

async function asEditor(page: Page) {
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      json: {
        id: 'e1', email: 'kana@example.com', displayName: 'Kana', role: 'editor', verified: true,
        createdAt: new Date().toISOString(), slug: 'kana', avatar: null, emailVerified: true,
        needsCguReconsent: false, onboarded: true, isAdult: true, preferences: { theme: 'system', dmPolicy: 'requests' },
      },
    }),
  );
}

test('shows rising genres and accelerating titles, and the 7 j window refetches', async ({ page }) => {
  await asEditor(page);
  const windows: (string | null)[] = [];
  await page.route(`${API}/editeur/trends?**`, (route) => {
    const w = new URL(route.request().url()).searchParams.get('window');
    windows.push(w);
    return route.fulfill({ json: { ...TRENDS, window: Number(w) } });
  });
  await page.goto('/espace-editeur/tendances');
  await expect(page.getByRole('heading', { name: 'Tendances' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Les Marées' })).toBeVisible();
  await expect(page.getByLabel('Plus 24 pour cent sur 30 jours')).toBeVisible();
  await page.getByRole('button', { name: '7 j' }).click();
  await expect(page.getByLabel('Plus 24 pour cent sur 7 jours')).toBeVisible();
  expect(windows).toEqual(['30', '7']);
});

test('empty state and error with retry', async ({ page }) => {
  await asEditor(page);
  let fail = true;
  await page.route(`${API}/editeur/trends?**`, (route) =>
    fail ? route.fulfill({ status: 403, json: { statusCode: 403, message: 'Interdit' } }) : route.fulfill({ json: { window: 30, risingGenres: [], acceleratingTitles: [] } }),
  );
  await page.goto('/espace-editeur/tendances');
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toContainText('Impossible de charger les tendances.');
  fail = false;
  await page.getByRole('button', { name: 'Réessayer' }).click();
  await expect(page.getByText('Pas encore assez de données pour dégager des tendances.')).toBeVisible();
});
