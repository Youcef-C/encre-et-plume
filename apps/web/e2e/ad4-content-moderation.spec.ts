/**
 * AD-4 · Content moderation of works and illustrations. Browser-side API mocked (page.route), like
 * ad3-editor-accounts.spec.ts. The work page is the seeded `lames-de-brume` (its server render is the real
 * public one); the client refetch below carries the moderation state the bar acts on.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const NOTICE = { motif: 'Planches copiées sans autorisation', at: '2026-12-10T10:00:00.000Z' };

const WORK = {
  id: 'w1', slug: 'lames-de-brume', title: 'Lames de Brume', cover: null, genre: 'Seinen', themes: [], format: 'Manga', complete: true,
  audienceRating: 'Tous publics', meta: '', publishedAt: '2024-03-14T00:00:00.000Z', synopsis: 'Deux âmes liées par la brume.', hashtags: [],
  proseExcerpt: null, likeCount: 3400, readCount: 128000, favoriteCount: 340, ratingAvg: 4.5, ratingStoryAvg: 4.5, ratingArtAvg: 4.5,
  reviewCount: 0, chapterCount: 12, team: [], fundingGoals: [], reviews: [], collectionItems: null, moderation: null,
};

const ROW = {
  id: 'w1', type: 'work', title: 'Lames de Brume', path: '/oeuvre/lames-de-brume', cover: null, creatorNames: ['Camille Roux', 'Yuki Moreau'],
  state: 'signale', openReports: 2, moderation: null,
};

async function as(page: Page, role: 'admin' | 'maintainer' | 'utilisateur') {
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
}

async function mockWork(page: Page, moderation: typeof NOTICE | null) {
  await page.route(`${API}/works/lames-de-brume`, (route) => route.fulfill({ json: { ...WORK, moderation } }));
  await page.route(`${API}/works/lames-de-brume/chapters**`, (route) => route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 10, totalPages: 0 } }));
  await page.route(`${API}/works/lames-de-brume/planches`, (route) => route.fulfill({ json: [] }));
  await page.route(`${API}/works/w1/reviews**`, (route) => route.fulfill({ json: { global: 0, story: 0, art: 0, count: 0, reviews: [], nextCursor: null, mine: null, canModerate: false } }));
}

test('a maintainer revokes a work from its page: motif required, then the banner and « Rétablir »', async ({ page }) => {
  await as(page, 'maintainer');
  await mockWork(page, null);
  let sent: unknown = null;
  await page.route(`${API}/admin/content/work/w1/status`, (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({ json: { id: 'w1', type: 'work', moderation: NOTICE } });
  });
  await page.goto('/oeuvre/lames-de-brume');
  await expect(page.getByText('MODÉRATION', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: "Révoquer l'œuvre" }).click();
  const dialog = page.getByRole('dialog', { name: "Révoquer l'œuvre" });
  await dialog.getByRole('button', { name: "Masquer l'œuvre" }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Indiquez le motif de la révocation.');
  await dialog.getByLabel('Motif de la révocation').fill('Planches copiées sans autorisation');
  await dialog.getByRole('button', { name: "Masquer l'œuvre" }).click();
  await expect.poll(() => sent).toEqual({ action: 'revoke', motif: 'Planches copiées sans autorisation' });
  const banner = page.getByRole('status', { name: 'Œuvre révoquée' });
  await expect(banner).toContainText('Motif : Planches copiées sans autorisation');
  await expect(banner.getByRole('button', { name: 'Rétablir' })).toBeVisible();
});

test('restoring a revoked work asks for confirmation', async ({ page }) => {
  await as(page, 'admin');
  await mockWork(page, NOTICE);
  let sent: unknown = null;
  await page.route(`${API}/admin/content/work/w1/status`, (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({ json: { id: 'w1', type: 'work', moderation: null } });
  });
  await page.goto('/oeuvre/lames-de-brume');
  await page.getByRole('status', { name: 'Œuvre révoquée' }).getByRole('button', { name: 'Rétablir' }).click();
  await page.getByRole('button', { name: "Rétablir l'œuvre" }).click();
  await expect.poll(() => sent).toEqual({ action: 'restore' });
  await expect(page.getByRole('status', { name: 'Œuvre révoquée' })).toHaveCount(0);
});

test('the server 404s a revoked work, its creators still open it from the browser', async ({ page }) => {
  // The server render asks the real API anonymously: an unknown slug there plays the revoked work (404).
  await as(page, 'utilisateur');
  const slug = 'ad4-oeuvre-revoquee';
  await page.route(`${API}/works/${slug}`, (route) => route.fulfill({ json: { ...WORK, slug, moderation: NOTICE } }));
  const response = await page.goto(`/oeuvre/${slug}`);
  expect(response?.status()).toBe(404); // crawlers keep the real 404
  await expect(page.getByRole('status', { name: 'Œuvre révoquée' })).toContainText('Motif : Planches copiées sans autorisation');
  await expect(page.getByRole('button', { name: 'Rétablir' })).toHaveCount(0);
});

test('a signed-out visitor gets the normal 404 page', async ({ page }) => {
  await page.route('**/auth/me', (route) => route.fulfill({ status: 401, json: { statusCode: 401, message: 'Non authentifié', error: 'UNAUTHORIZED' } }));
  await page.goto('/oeuvre/ad4-oeuvre-revoquee');
  await expect(page.getByRole('heading', { name: 'Page introuvable' })).toBeVisible();
});

test('a reader never sees the moderation bar', async ({ page }) => {
  await as(page, 'utilisateur');
  await mockWork(page, null);
  await page.goto('/oeuvre/lames-de-brume');
  await expect(page.getByRole('heading', { level: 1, name: 'Lames de Brume' })).toBeVisible();
  await expect(page.getByText('MODÉRATION', { exact: true }).first()).toHaveCount(0);
});

test('the « Contenus » console filters by visibility at once and revokes a row', async ({ page }) => {
  await as(page, 'maintainer');
  const queries: string[] = [];
  await page.route(`${API}/admin/content?**`, (route) => {
    queries.push(new URL(route.request().url()).search);
    return route.fulfill({ json: { items: [ROW], total: 1, page: 1, pageSize: 20 } });
  });
  let sent: unknown = null;
  await page.route(`${API}/admin/content/work/w1/status`, (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({ json: { id: 'w1', type: 'work', moderation: NOTICE } });
  });
  await page.goto('/admin/contenus');
  await expect(page.getByRole('link', { name: 'Contenus' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('link', { name: 'Lames de Brume' })).toBeVisible();
  const filter = page.getByRole('group', { name: 'Filtrer par visibilité' });
  await filter.getByRole('button', { name: 'Signalé' }).click();
  await expect(filter).toHaveAttribute('data-oeuvrefilter', 'Signalé');
  await expect.poll(() => queries.at(-1)).toContain('visibility=signale');
  await page.getByRole('button', { name: 'Révoquer, Lames de Brume' }).click();
  await page.getByLabel('Motif de la révocation').fill('Plagiat avéré');
  await page.getByRole('button', { name: "Masquer l'œuvre" }).click();
  await expect.poll(() => sent).toEqual({ action: 'revoke', motif: 'Plagiat avéré' });
});

test('the console is usable at 375px without horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await as(page, 'admin');
  await page.route(`${API}/admin/editor-accounts/counts`, (route) => route.fulfill({ json: { pending: 0 } }));
  await page.route(`${API}/admin/content?**`, (route) => route.fulfill({ json: { items: [ROW], total: 1, page: 1, pageSize: 20 } }));
  await page.goto('/admin/contenus');
  await expect(page.getByRole('link', { name: 'Lames de Brume' })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
