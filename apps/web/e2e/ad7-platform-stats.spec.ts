/**
 * AD-7 · Statistiques. API mocked (page.route), like ad3-editor-accounts.spec.ts.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const DAYS = Array.from({ length: 30 }, (_, i) => ({ day: new Date(Date.UTC(2026, 10, 14 + i)).toISOString().slice(0, 10), visits: 10, uniques: 5, reads: 2, signups: 1 }));
// A preset ends yesterday, so the page labels it « sur 30 jours ».
const ago = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const PERIOD = { from: ago(30), to: ago(1), days: 30, prevFrom: ago(60), prevTo: ago(31) };
const STATS = {
  period: PERIOD,
  users: 1240, works: 87, reads: 52000, contestsActive: 2, reports: { open: 3, resolved: 11 },
  funnel: { registered: 1240, contributors: 310, creators: 124, publishedAuthors: 62 },
  topWorks: [{ id: 'w1', slug: 'neon-sutra', title: 'Néon Sutra', readCount: 9000, likeCount: 400, favoriteCount: 120, reviewCount: 30, comments: 80, interactionRate: 7 }],
  topGenres: [{ genre: 'Seinen', works: 12, reads: 30000 }],
  publications: DAYS.map((d, i) => ({ day: d.day, works: 0, chapters: i === 29 ? 3 : 0, illustrations: i === 29 ? 1 : 0 })),
  series: DAYS, signupConversion: 20, generatedAt: '2026-12-14T10:00:00.000Z',
};

const TRENDS = {
  period: PERIOD,
  risingGenres: [{ genre: 'Seinen', momentum: 24, reads: 1200, isNew: false }],
  acceleratingTitles: [{ workId: 'w1', slug: 'les-marees', title: 'Les Marées', genre: 'Seinen', acceleration: 58, reads: 340, isNew: false }],
  keyFigures: ['reads', 'works', 'chapters', 'reviews', 'creators'].map((key) => ({ key, value: 12, previous: 10, change: 20 })),
  dailyReads: [{ day: '2026-12-12', reads: 40, previous: 10 }, { day: '2026-12-13', reads: 214, previous: 20 }],
  genreShares: [{ genre: 'Seinen', reads: 900, share: 100 }],
  newTalents: [],
  topRated: [],
  talentRegions: [{ region: 'Bretagne', creators: 12 }],
  formats: [{ format: 'manga', reads: 900, share: 100 }],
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
  await page.route(`${API}/admin/editor-accounts/counts`, (route) => route.fulfill({ json: { pending: 0 } }));
  await page.route(`${API}/admin/stats?**`, (route) => route.fulfill({ json: STATS }));
  // Task 36 fix 2: the Tendances part reads the admin-scope endpoint, never the publisher view.
  await page.route(`${API}/admin/stats/trends?**`, (route) => route.fulfill({ json: TRENDS }));
}

test('an admin reads the headline metrics, the funnel and the audience', async ({ page }) => {
  await asStaff(page, 'admin');
  await page.goto('/admin/statistiques');
  await expect(page.getByRole('link', { name: 'Statistiques' })).toBeVisible();
  await expect(page.getByLabel('Chiffres clés de la plateforme').getByText('Comptes')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Part des comptes qui publient' }).getByRole('listitem', { name: /^Publication/ })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Les 7 derniers jours' })).toBeVisible();
});

test('2026-08-05 addendum: top genres, publications per day and type, interaction rate', async ({ page }) => {
  await asStaff(page, 'admin');
  await page.goto('/admin/statistiques');
  await expect(page.getByRole('table', { name: 'Genres les plus lus sur 30 jours' }).getByText('Seinen')).toBeVisible();
  await expect(page.getByRole('table', { name: 'Publications par jour' }).getByRole('row')).toHaveCount(2);
  await expect(page.getByText("d'interaction")).toBeVisible();
  for (const width of [375, 768]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth + 1)).toBe(true);
  }
});

test('Task 36: the Tendances sections with the period, charts that turn red on hover, CSV exports', async ({ page }) => {
  await asStaff(page, 'admin');
  await page.goto('/admin/statistiques');
  for (const name of ['Lectures par jour', 'Genres en hausse', 'Titres en accélération', 'Nouveaux talents', 'Les mieux notées', 'Où sont les talents']) {
    await expect(page.getByRole('region', { name })).toBeVisible();
  }
  const bar = page.getByRole('group', { name: /lectures sur 30 jours, contre/ }).getByRole('img', { name: /^13 déc\./ });
  await bar.hover();
  await expect(page.getByRole('tooltip')).toContainText('214 lectures');
  await expect(page.getByRole('link', { name: 'Exporter (CSV)' }).first()).toHaveAttribute('href', /\/admin\/stats\/trends\/export\?list=daily&window=30/);
  await page.getByRole('button', { name: '90 j' }).click();
  await expect(page).toHaveURL(/days=90/);
  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth + 1)).toBe(true);
  }
});

test('a maintainer has no Statistiques tab', async ({ page }) => {
  await asStaff(page, 'maintainer');
  await page.goto('/admin/signalements');
  await expect(page.getByRole('link', { name: 'Statistiques' })).toHaveCount(0);
});
