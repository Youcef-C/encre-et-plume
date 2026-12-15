/**
 * F-3 / PUB-3 · the profile « Avis » tab lists the person's published reviews (it showed « À venir »).
 * Real backend and the dev seed: dr1-yuki-moreau wrote the « lames-de-brume » review (seed.js WORK_REVIEWS).
 * Written but not run by the stream.
 */
import { test, expect } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

test('F3-AVIS-1: a visitor reads a person’s reviews from the profile « Avis » tab', async ({ page }) => {
  await page.goto('/dr1-yuki-moreau');
  await page.getByRole('tab', { name: 'Avis' }).click();
  const panel = page.getByRole('tabpanel');
  await expect(panel.getByRole('heading', { name: 'Avis publiés' })).toBeVisible({ timeout: 10_000 });
  await expect(panel.getByRole('link', { name: 'Lames de Brume' })).toHaveAttribute('href', '/oeuvre/lames-de-brume');
  await expect(panel.getByText('Une plume incroyable, hâte de lire la suite.')).toBeVisible();
  await expect(panel.getByText('À venir')).toHaveCount(0);
});

test('F3-AVIS-2: GET /profiles/:slug/reviews is public, paged, and 404s on an unknown profile', async ({ request }) => {
  const ok = await request.get(`${API}/profiles/dr1-yuki-moreau/reviews`);
  expect(ok.status()).toBe(200);
  const body = await ok.json();
  expect(Array.isArray(body.items)).toBe(true);
  expect(body).toHaveProperty('nextCursor');
  expect((await request.get(`${API}/profiles/personne-inconnue-xyz/reviews`)).status()).toBe(404);
});

for (const width of [375, 768]) {
  test(`F3-AVIS-3: the « Avis » list reflows without horizontal overflow at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/dr1-yuki-moreau');
    await page.getByRole('tab', { name: 'Avis' }).click();
    await expect(page.getByRole('heading', { name: 'Avis publiés' })).toBeVisible({ timeout: 10_000 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
}
