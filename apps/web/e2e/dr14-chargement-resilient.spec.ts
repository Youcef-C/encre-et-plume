/**
 * DR-14 — Chargement résilient : squelette + réessai + toast.
 *
 * Hermetic (page.route only, no DB): a transient failure must keep the catalogue's skeleton, raise
 * the single merged toast and never draw the red block; once the request succeeds the grid appears
 * and the toast goes away. The terminal path (a 404 on an œuvre) must still be immediate.
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

const works = [
  { id: '1', slug: 'lames-de-brume', title: 'Lames de Brume', genre: 'Seinen', chapterCount: 12, likeCount: 3400, complete: true, format: 'Manga', cover: null },
];
const trending = [
  { id: '1', slug: 'neon-sutra', rank: 1, title: 'Néon Sutra', cover: null, genre: 'Shōnen', likeCount: 8100, growthPct: 24 },
];

const TOAST = 'Connexion instable, nouvelle tentative…';
/** The red block DR-14 must never show for a transient failure (byte-identical to CatalogGrid). */
const RED_BLOCK = 'Impossible de charger le catalogue. Veuillez réessayer.';

async function mockRailFeeds(page: Page) {
  await page.route(`${API}/catalog/trending`, (route) => route.fulfill({ json: trending }));
  await page.route(`${API}/contests/active`, (route) => route.fulfill({ json: null }));
  await page.route(`${API}/catalog/editor-pick`, (route) => route.fulfill({ json: [] }));
  await page.route(`${API}/auth/me`, (route) =>
    route.fulfill({ status: 401, json: { statusCode: 401, message: 'Non authentifié', error: 'UNAUTHORIZED' } }),
  );
}

const catalogPage = { items: works, total: works.length, page: 1, pageSize: 12, totalPages: 1 };

/**
 * Route ONLY the catalogue list (`/catalog` and `/catalog?…`) — not `/catalog/trending` or
 * `/catalog/editor-pick`, which a `/catalog**` glob would also swallow (and it wins over the rail
 * routes, being registered later).
 */
async function mockCatalogList(page: Page, failing: { value: boolean }) {
  const handler = (route: Parameters<Parameters<Page['route']>[1]>[0]) =>
    failing.value ? route.abort() : route.fulfill({ json: catalogPage });
  await page.route(`${API}/catalog`, handler);
  await page.route(`${API}/catalog?**`, handler);
}

test.describe('DR-14 — chargement résilient', () => {
  test.beforeEach(async ({ page }) => {
    await mockRailFeeds(page);
  });

  test('a transient failure keeps the skeleton, raises the toast, and never shows a red block', async ({ page }) => {
    // Fail every catalogue request until the test lets one through.
    const failing = { value: true };
    await mockCatalogList(page, failing);

    await page.goto('/decouvrir');

    // The skeleton stays — announced as a loading status, not an alert.
    await expect(page.getByLabel('Chargement du catalogue…')).toBeVisible();
    await expect(page.getByText(RED_BLOCK)).toHaveCount(0);

    // The toast appears only once the first RE-try has also failed (~0,5 s later).
    await expect(page.getByText(TOAST)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(TOAST)).toHaveCount(1); // merged, never a stack
    await expect(page.getByText(RED_BLOCK)).toHaveCount(0);

    // Let the request through: the grid renders and the toast disappears.
    failing.value = false;
    await expect(page.locator('.ep-decouvrir-results').getByText('Lames de Brume')).toBeVisible({ timeout: 40_000 });
    await expect(page.getByText(TOAST)).toHaveCount(0);
    await expect(page.getByText(RED_BLOCK)).toHaveCount(0);
  });

  test('« Réessayer maintenant » retries immediately and clears the toast', async ({ page }) => {
    const failing = { value: true };
    await mockCatalogList(page, failing);

    await page.goto('/decouvrir');
    const action = page.getByRole('button', { name: 'Réessayer maintenant' });
    await expect(action).toBeVisible({ timeout: 15_000 });

    failing.value = false;
    await action.click();
    await expect(page.locator('.ep-decouvrir-results').getByText('Lames de Brume')).toBeVisible({ timeout: 40_000 });
    await expect(page.getByText(TOAST)).toHaveCount(0);
  });

  // F-24 changed the SHAPE of this path, not the guarantee: the server wrapper now calls
  // `notFound()` when the work's metadata fetch 404s, so an unknown slug is a real HTTP 404 rendering
  // « Page introuvable » — the client component never mounts, so there is no client fetch to retry.
  // DR-14's own guarantee (a terminal failure never enters the retry loop and never toasts) is what
  // is still asserted here; the client-side « Œuvre introuvable » view stays covered by
  // `__tests__/OeuvreClient.test.tsx` ("does not retry a 404").
  test('the terminal 404 path does not regress: an unknown slug is an immediate HTTP 404', async ({ page }) => {
    const response = await page.goto('/oeuvre/inconnu-xyz');

    expect(response?.status()).toBe(404);
    await expect(page.getByRole('heading', { level: 1, name: 'Page introuvable' })).toBeVisible();
    await expect(page.getByText(TOAST)).toHaveCount(0);

    // No retry loop on a terminal failure.
    await page.waitForTimeout(1500);
    await expect(page.getByText(TOAST)).toHaveCount(0);
  });

  test('the toast stays readable and tappable at 375 / 768 / 1280', async ({ page }) => {
    await mockCatalogList(page, { value: true });

    for (const width of [375, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/decouvrir');

      const toast = page.getByText(TOAST);
      await expect(toast).toBeVisible({ timeout: 15_000 });

      const box = (await toast.locator('xpath=ancestor-or-self::*[@role="status"]').first().boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1);

      const action = page.getByRole('button', { name: 'Réessayer maintenant' });
      const actionBox = (await action.boundingBox())!;
      expect(actionBox.height).toBeGreaterThanOrEqual(44);

      // No horizontal overflow on the page itself.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
    }
  });
});

// DR-14 (backlog gap): the work page's chapter list fetches its remaining pages through useFetchState: skeleton rows,
// never a bare « Chargement… », and a transient failure is retried on its own. Real seeded « lames-de-brume » (12
// chapters, so page 2 exists); only the client-side page-2 request is mocked.
test('DR14-CH1: expanding the chapter list keeps a skeleton through a transient failure, then shows every chapter', async ({ page }) => {
  let calls = 0;
  await page.route(`${API}/works/lames-de-brume/chapters?page=2`, (route) =>
    ++calls === 1 ? route.fulfill({ status: 503, json: { statusCode: 503, message: 'Service indisponible' } }) : route.continue(),
  );
  await page.goto('/oeuvre/lames-de-brume');
  await page.getByRole('button', { name: 'Voir les 12 chapitres' }).click();
  await expect(page.getByRole('status', { name: 'Chargement des chapitres…' })).toBeVisible();
  await expect(page.getByText('Chargement…', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Ch. 12', { exact: false }).first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('status', { name: 'Chargement des chapitres…' })).toHaveCount(0);
  expect(calls).toBeGreaterThanOrEqual(2);
});
