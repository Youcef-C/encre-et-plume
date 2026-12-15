/**
 * PUB-4 — Follow a creator. Real backend + seeded dev DB (apps/api/prisma/seed.js).
 * Camille (dr1-camille-roux) has 3 seeded followers (Théo, Léa, Hugo); Yuki is not one of them.
 * The follow test ends by unfollowing so the suite leaves the seed state unchanged.
 */
import { test, expect, type Page } from '@playwright/test';

const PASSWORD = 'password123';
const YUKI_EMAIL = 'yuki.moreau@seed.encre-et-plume.local';
const CAMILLE_EMAIL = 'camille.roux@seed.encre-et-plume.local';

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

const followers = (page: Page) => page.locator('.pp-stats span', { hasText: 'abonnés' }).locator('b');

test.describe('PUB-4 follow a creator', () => {
  test('visitor sees Suivre and is sent to sign in on click', async ({ page }) => {
    await page.goto('/dr1-camille-roux');
    await page.getByRole('button', { name: /^Suivre Camille/ }).click();
    await expect(page).toHaveURL(/\/connexion/);
  });

  test('a signed-in viewer follows and unfollows, count and state persist', async ({ page }) => {
    await login(page, YUKI_EMAIL);
    // The server-rendered profile shows the count before React hydrates; the client's own profile read is
    // the sign the Suivre button is live (a click before it is lost).
    const hydrated = page.waitForResponse((r) => r.url().includes('/profiles/dr1-camille-roux') && r.request().method() === 'GET');
    await page.goto('/dr1-camille-roux');
    await hydrated;
    // Until the session resolves the button treats the viewer as a visitor (« Suivre » → /connexion).
    await expect(page.getByRole('button', { name: /^Menu de / })).toBeVisible({ timeout: 10_000 });
    await expect(followers(page)).toHaveText('3');

    // The button is optimistic: wait for the write itself, or the reload below can abort it in flight.
    const followed = page.waitForResponse((r) => r.url().endsWith('/follows') && r.request().method() === 'POST');
    await page.getByRole('button', { name: /^Suivre Camille/ }).click();
    expect((await followed).ok()).toBe(true);
    await expect(followers(page)).toHaveText('4');
    await expect(page.getByRole('button', { name: /^Ne plus suivre Camille/ })).toHaveAttribute('aria-pressed', 'true');

    const rehydrated = page.waitForResponse((r) => r.url().includes('/profiles/dr1-camille-roux') && r.request().method() === 'GET');
    await page.reload();
    await rehydrated;
    await expect(page.getByRole('button', { name: /^Menu de / })).toBeVisible({ timeout: 10_000 });
    await expect(followers(page)).toHaveText('4');
    await expect(page.getByRole('button', { name: /^Ne plus suivre Camille/ })).toBeVisible();

    const unfollowed = page.waitForResponse((r) => r.url().includes('/follows') && r.request().method() === 'DELETE');
    await page.getByRole('button', { name: /^Ne plus suivre Camille/ }).click();
    expect((await unfollowed).ok()).toBe(true); // leaves the seed state as found
    await expect(followers(page)).toHaveText('3');
    await expect(page.getByRole('button', { name: /^Suivre Camille/ })).toHaveAttribute('aria-pressed', 'false');
  });

  test('no follow button on your own profile', async ({ page }) => {
    await login(page, CAMILLE_EMAIL);
    await page.goto('/dr1-camille-roux');
    await expect(page.getByRole('button', { name: /^Suivre / })).toHaveCount(0);
  });

  test('POST /follows rejects following yourself', async ({ page }) => {
    await login(page, CAMILLE_EMAIL);
    const me = await page.request.get(`${process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001'}/auth/me`);
    const { id } = await me.json();
    const res = await page.request.post(`${process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001'}/follows`, { data: { creatorId: id } });
    expect(res.status()).toBe(400);
  });
});
