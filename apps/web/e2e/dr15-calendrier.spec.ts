/**
 * DR-15 · Release calendar « Calendrier ». Browser-side API mocked (page.route), like the other mocked specs.
 */
import { test, expect } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
const ITEM = {
  chapterId: 'c1', chapterNumber: 13, chapterTitle: 'Le seuil', workId: 'w1', workSlug: 'lames-de-brume', workTitle: 'Lames de Brume',
  cover: null, genre: 'Seinen', format: 'Manga', is18plus: false, premium: false, releaseAt: tomorrow, status: 'scheduled', isFollowed: false,
};

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const CONTEST = { id: 'k1', title: 'Concours Encrage', startAt: day(-1), endsAt: day(2) };

test.describe('DR-15 calendrier', () => {
  test.beforeEach(async ({ page }) => {
    await page.route(`${API}/releases**`, (route) => route.fulfill({ json: { items: [ITEM], truncated: false, contests: [CONTEST] } }));
  });

  test('header link opens the week view with a release, month view counts it', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: 'Calendrier', exact: true }).first().click();
    await expect(page).toHaveURL(/\/calendrier$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Calendrier des sorties' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Lames de Brume, chapitre 13/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Suivre les sorties/ })).toHaveCount(0);
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(page.getByTestId('cal-band').first()).toHaveAttribute('href', '/concours/k1');
    await page.getByRole('button', { name: 'Mois' }).click();
    await expect(page.getByRole('button', { name: /1 sortie/ }).first()).toBeVisible();
  });

  test('empty period offers Découvrir', async ({ page }) => {
    await page.route(`${API}/releases**`, (route) => route.fulfill({ json: { items: [], truncated: false, contests: [] } }));
    await page.goto('/calendrier');
    await expect(page.getByText('Aucune sortie programmée cette semaine')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Découvrir' }).last()).toHaveAttribute('href', '/decouvrir');
  });

  test('no horizontal overflow on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto('/calendrier');
    await expect(page.getByRole('link', { name: /Lames de Brume/ })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});
