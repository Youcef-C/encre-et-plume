/**
 * DR-4 · « Sens de lecture » is remembered per reader (on the server, per work) and follows the account to
 * another browser; a visitor keeps it in this browser only. Real backend, the seeded manga « lames-de-brume »
 * (right-to-left by default) and the MC10_FRESH fixture. Written but not run by the stream.
 */
import { test, expect, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const ACCOUNTS: Record<string, { email: string; id: string }> = JSON.parse(
  fs.readFileSync(path.join(__dirname, '.e2e-accounts.json'), 'utf8'),
);

async function login(page: Page) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(ACCOUNTS['MC10_FRESH'].email);
  await page.getByLabel(/mot de passe/i).fill('password123');
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
  await expect(page.getByRole('button', { name: /^Menu de / })).toBeVisible({ timeout: 10_000 });
}

const directionSwitch = (page: Page) => page.getByRole('button', { name: /^Sens :/ });

test.describe.configure({ mode: 'serial' });

test('DR4-DIR-1: a signed-in reader’s flip follows the account to another browser', async ({ page, browser }) => {
  await login(page);
  await page.request.put(`${API}/me/reading-progress/lames-de-brume/direction`, { data: { direction: 'rtl' } }); // known start
  await page.goto('/lecteur/lames-de-brume');
  await expect(page.getByRole('slider')).toHaveAttribute('dir', 'rtl', { timeout: 10_000 });
  await directionSwitch(page).click();
  await expect(page.getByRole('slider')).toHaveAttribute('dir', 'ltr');
  await expect.poll(async () => (await (await page.request.get(`${API}/me/reading-progress/lames-de-brume/direction`)).json()).direction).toBe('ltr');

  const other = await browser.newContext();
  const second = await other.newPage();
  await login(second);
  await second.goto('/lecteur/lames-de-brume');
  await expect(second.getByRole('slider')).toHaveAttribute('dir', 'ltr', { timeout: 10_000 });
  expect(await second.evaluate(() => localStorage.getItem('ep:reading-direction:lames-de-brume'))).toBeNull();
  await second.request.put(`${API}/me/reading-progress/lames-de-brume/direction`, { data: { direction: 'rtl' } }); // put back
  await other.close();
});

test('DR4-DIR-2: a visitor’s choice stays in the browser and the API needs a session', async ({ page, request }) => {
  await page.goto('/lecteur/lames-de-brume');
  await expect(page.getByRole('slider')).toHaveAttribute('dir', 'rtl', { timeout: 10_000 });
  await directionSwitch(page).click();
  expect(await page.evaluate(() => localStorage.getItem('ep:reading-direction:lames-de-brume'))).toBe('ltr');
  await page.reload();
  await expect(page.getByRole('slider')).toHaveAttribute('dir', 'ltr', { timeout: 10_000 });
  expect((await request.get(`${API}/me/reading-progress/lames-de-brume/direction`)).status()).toBe(401);
});
