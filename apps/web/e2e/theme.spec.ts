/**
 * Theme — follows the system light/dark setting (owner, 2026-12-13). No picker.
 *   - HTML always arrives with data-theme="system" (even with a stale dark cookie / preference)
 *   - The page paints the redesign's dark paper when the system is dark, the light paper otherwise
 *   - The avatar dropdown offers no theme toggle
 */
import { test, expect, type Page } from '@playwright/test';

async function mockLogin(page: Page, displayName: string) {
  const slug = displayName.toLowerCase().replace(/\s+/g, '-');
  await page.route('**/auth/me', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'mock-theme-user',
          email: 'theme-user@test.com',
          displayName,
          role: 'utilisateur',
          verified: false,
          slug,
          createdAt: new Date().toISOString(),
          preferences: { theme: 'dark', dmPolicy: 'requests' }, // stale dark preference must be ignored
        }),
      });
    } else {
      await route.continue();
    }
  });
  await page.route('**/auth/logout', (route) => route.fulfill({ status: 204, body: '' }));
  await page.goto('/');
  await expect(
    page.getByRole('button', { name: new RegExp(`menu de ${displayName}`, 'i') }),
  ).toBeVisible({ timeout: 10_000 });
}

test('THEME-1: SSR always renders html[data-theme="system"], even with a stale dark cookie', async ({
  page,
  baseURL,
}) => {
  await page.context().addCookies([
    { name: 'ep_theme', value: 'dark', url: baseURL ?? 'http://localhost:3000' },
  ]);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'system');
});

test('THEME-1b: the body paper follows the system colour scheme', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/decouvrir');
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(27, 27, 29)');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(236, 236, 236)');
});

test('THEME-2: "system" sticks even when the account preference says dark', async ({
  page,
}) => {
  await mockLogin(page, 'Theme User');
  const dataTheme = await page.evaluate(() => document.documentElement.dataset.theme);
  expect(dataTheme).toBe('system');
});

test('THEME-3: avatar dropdown no longer offers the theme toggle', async ({ page }) => {
  await mockLogin(page, 'Theme User');
  await page.getByRole('button', { name: /menu de theme user/i }).click();
  await expect(page.getByRole('menu')).toBeVisible({ timeout: 5_000 });
  await expect(page.getByRole('group', { name: 'Thème' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /sombre/i })).toHaveCount(0);
});
