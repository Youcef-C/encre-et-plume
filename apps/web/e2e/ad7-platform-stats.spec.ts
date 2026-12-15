/**
 * AD-7 · Statistiques. API mocked (page.route), like ad3-editor-accounts.spec.ts.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const DAYS = Array.from({ length: 30 }, (_, i) => ({ day: `2026-11-${String(14 + i).padStart(2, '0')}`, visits: 10, uniques: 5, reads: 2, signups: 1 }));
const STATS = {
  users: 1240, works: 87, reads: 52000, contestsActive: 2, reports: { open: 3, resolved: 11 },
  funnel: { registered: 1240, contributors: 310, creators: 124, publishedAuthors: 62 },
  topWorks: [{ id: 'w1', slug: 'neon-sutra', title: 'Néon Sutra', readCount: 9000, likeCount: 400, favoriteCount: 120, reviewCount: 30, comments: 80, interactionRate: 7 }],
  topGenres: [{ genre: 'Seinen', works: 12, reads: 30000 }],
  publications: DAYS.map((d, i) => ({ day: d.day, works: 0, chapters: i === 29 ? 3 : 0, illustrations: i === 29 ? 1 : 0 })),
  series: DAYS, signupConversion: 20, generatedAt: '2026-12-14T10:00:00.000Z',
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
  await page.route(`${API}/admin/stats`, (route) => route.fulfill({ json: STATS }));
}

test('an admin reads the headline metrics, the funnel and the audience', async ({ page }) => {
  await asStaff(page, 'admin');
  await page.goto('/admin/statistiques');
  await expect(page.getByRole('link', { name: 'Statistiques' })).toBeVisible();
  await expect(page.getByLabel('Chiffres clés').getByText('Comptes')).toBeVisible();
  await expect(page.getByLabel('Entonnoir des comptes').getByText('Publication')).toBeVisible();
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

test('a maintainer has no Statistiques tab', async ({ page }) => {
  await asStaff(page, 'maintainer');
  await page.goto('/admin/signalements');
  await expect(page.getByRole('link', { name: 'Statistiques' })).toHaveCount(0);
});
