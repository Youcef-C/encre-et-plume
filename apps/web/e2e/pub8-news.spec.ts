/**
 * PUB-8 — « Actualités » feed + article. Real backend + seeded dev DB (apps/api/prisma/seed.js):
 * four published articles (one linked to the « Prix du jeune mangaka 2026 » contest) and one draft
 * that must never be public. Read-only: nothing here mutates data.
 */
import { test, expect } from '@playwright/test';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
const CONCOURS_ARTICLE = '00000000-0000-7000-8000-000000000601';
const DRAFT_ARTICLE = '00000000-0000-7000-8000-000000000605';

test.describe('PUB-8 news', () => {
  test('the header link opens the feed, a category chip filters it, an item opens the article', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: 'Actualités', exact: true }).first().click();
    await expect(page).toHaveURL(/\/actualites$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Actualités' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2 }).first()).toBeVisible();
    await expect(page.getByText('Brouillon : annonce à venir')).toHaveCount(0);

    await page.getByRole('button', { name: 'Concours', exact: true }).click();
    await expect(page).toHaveURL(/category=concours/);
    const item = page.getByRole('link', { name: /Prix du jeune mangaka 2026/ });
    await expect(item).toBeVisible();
    await expect(page.getByRole('link', { name: /Live de sortie/ })).toHaveCount(0);

    await item.click();
    await expect(page).toHaveURL(new RegExp(`/actualites/${CONCOURS_ARTICLE}$`));
    await expect(page.getByRole('heading', { level: 1, name: /Prix du jeune mangaka 2026/ })).toBeVisible();
    await expect(page.getByText(/min de lecture/)).toBeVisible();
    await expect(page.locator('.ep-news-body h2').first()).toBeVisible();
    await expect(page.locator('.ep-news-body blockquote')).toBeVisible();
  });

  test('an article linked to a contest shows the « Concours lié » sidebar', async ({ page }) => {
    await page.goto(`/actualites/${CONCOURS_ARTICLE}`);
    const aside = page.getByRole('complementary', { name: 'Concours lié' });
    await expect(aside).toBeVisible();
    await expect(aside.getByText('Récompenses')).toBeVisible();
    await expect(aside.getByRole('link', { name: /Voir le concours/ })).toHaveAttribute('href', '/concours');
  });

  test('a draft and an unknown article are not public (API 404, page 404 state)', async ({ page }) => {
    expect((await page.request.get(`${API}/news/${DRAFT_ARTICLE}`)).status()).toBe(404);
    await page.goto(`/actualites/${DRAFT_ARTICLE}`);
    await expect(page.getByRole('heading', { name: 'Article introuvable' })).toBeVisible();
    await page.getByRole('link', { name: /Actualités/ }).first().click();
    await expect(page).toHaveURL(/\/actualites$/);
  });

  test('GET /news is paginated and public, and rejects an unknown category', async ({ page }) => {
    const res = await page.request.get(`${API}/news?category=a-chaud`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.items.every((i: { category: string }) => i.category === 'a_chaud')).toBe(true);
    expect(body).toHaveProperty('nextCursor');
    expect((await page.request.get(`${API}/news?category=nope`)).status()).toBe(400);
  });

  test('no horizontal overflow on mobile', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    for (const path of ['/actualites', `/actualites/${CONCOURS_ARTICLE}`]) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(overflow).toBe(false);
    }
  });
});
