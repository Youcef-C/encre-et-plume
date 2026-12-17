/**
 * PE-5 · Tendances (and Task 34's statistics). API mocked (page.route), like pe3-shortlist.spec.ts.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

const figures = (value: number) =>
  ['reads', 'works', 'chapters', 'reviews', 'creators'].map((key) => ({ key, value, previous: value ? 10 : 0, change: value ? 20 : null }));
const EMPTY_STATS = {
  keyFigures: figures(0),
  dailyReads: [{ day: '2026-12-15', reads: 0, previous: 0 }, { day: '2026-12-16', reads: 0, previous: 0 }],
  genreShares: [],
  newTalents: [],
  topRated: [],
  talentRegions: [],
  formats: [],
};
const period = (days: number) => ({ from: '2026-11-17', to: '2026-12-16', days, prevFrom: '2026-10-18', prevTo: '2026-11-16' });
const TRENDS = {
  period: period(30),
  risingGenres: [{ genre: 'Seinen', momentum: 24, reads: 1200, isNew: false }],
  acceleratingTitles: [{ workId: 'w1', slug: 'les-marees', title: 'Les Marées', genre: 'Seinen', acceleration: 58, reads: 340, isNew: false }],
  // Task 34: the statistics around the lists.
  keyFigures: figures(12),
  dailyReads: [{ day: '2026-12-15', reads: 40, previous: 10 }, { day: '2026-12-16', reads: 98, previous: 20 }],
  genreShares: [{ genre: 'Seinen', reads: 900, share: 60 }, { genre: null, reads: 600, share: 40 }],
  newTalents: [{ creatorId: 'c1', slug: 'nadia', name: 'Nadia Benali', avatar: null, role: 'dessinateur', city: 'Rennes', followersGained: 3 }],
  topRated: [{ workId: 'w9', slug: 'brume', title: 'Brume', genre: 'Josei', average: 4.125, reviews: 4 }],
  talentRegions: [{ region: 'Bretagne', creators: 12 }],
  formats: [{ format: 'manga', reads: 1250, share: 83 }, { format: 'histoire', reads: 250, share: 17 }],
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
    return route.fulfill({ json: { ...TRENDS, period: period(Number(w)) } });
  });
  await page.goto('/espace-editeur/tendances');
  await expect(page.getByRole('heading', { name: 'Tendances' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Les Marées' })).toBeVisible();
  await expect(page.getByLabel('Plus 24 pour cent sur 30 jours')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Chiffres clés' })).toContainText('Lectures');
  await expect(page.getByRole('group', { name: /138 lectures sur 30 jours/ })).toBeVisible();
  // Task 36: the shared chart kit, red on hover with a tooltip
  await page.getByRole('img', { name: /^16 déc\./ }).hover();
  await expect(page.getByRole('tooltip')).toContainText('98 lectures');
  await expect(page.getByRole('link', { name: 'Nadia Benali' })).toHaveAttribute('href', '/nadia');
  await expect(page.getByRole('link', { name: 'Brume' })).toHaveAttribute('href', '/oeuvre/brume');
  await page.getByRole('button', { name: '7 j' }).click();
  await expect(page.getByLabel('Plus 24 pour cent sur 7 jours')).toBeVisible();
  expect(windows).toEqual(['30', '7']);
});

test('empty state and error with retry', async ({ page }) => {
  await asEditor(page);
  let fail = true;
  await page.route(`${API}/editeur/trends?**`, (route) =>
    fail ? route.fulfill({ status: 403, json: { statusCode: 403, message: 'Interdit' } }) : route.fulfill({ json: { period: period(30), risingGenres: [], acceleratingTitles: [], ...EMPTY_STATS } }),
  );
  await page.goto('/espace-editeur/tendances');
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toContainText('Impossible de charger les tendances.');
  fail = false;
  await page.getByRole('button', { name: 'Réessayer' }).click();
  await expect(page.getByText('Aucun genre en hausse sur cette période.')).toBeVisible();
  await expect(page.getByText('Pas encore assez de données sur cette période.')).toHaveCount(6);
});
