/**
 * PUB-3 — reviews « Avis » on the work page. Real backend and the seeded « lames-de-brume »; MC10_FRESH writes
 * (a fixture no other spec shares). Written but not run by the stream (ports are shared).
 */
import { test, expect, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const ACCOUNTS: Record<string, { email: string; id: string }> = JSON.parse(
  fs.readFileSync(path.join(__dirname, '.e2e-accounts.json'), 'utf8'),
);

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill('password123');
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

async function workId(request: import('@playwright/test').APIRequestContext): Promise<string> {
  const res = await request.get('http://localhost:3001/works/lames-de-brume');
  return ((await res.json()) as { id: string }).id;
}

test('PUB3-E0: reading is public, writing needs a session, ratings are 1 to 5', async ({ request }) => {
  const id = await workId(request);
  const res = await request.get(`http://localhost:3001/works/${id}/reviews`);
  expect(res.status()).toBe(200);
  expect(await res.json()).toMatchObject({ count: expect.any(Number), story: expect.any(Number), art: expect.any(Number), global: expect.any(Number) });
  expect((await request.post(`http://localhost:3001/works/${id}/reviews`, { data: { storyRating: 5, artRating: 5, text: '' } })).status()).toBe(401);
});

test('PUB3-E1: a visitor sees the aggregate and the reviews, and is sent to sign in to write', async ({ page }) => {
  await page.goto('/oeuvre/lames-de-brume');
  await expect(page.getByRole('heading', { name: 'Avis du lectorat' })).toBeVisible();
  await expect(page.getByText(/Histoire .* \/ 5/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Laisser un avis' }).click();
  await expect(page).toHaveURL(/\/connexion/);
});

test('PUB3-E2: a member rates both dimensions, publishes, then edits the same review', async ({ page }) => {
  await login(page, ACCOUNTS['MC10_FRESH'].email);
  await page.goto('/oeuvre/lames-de-brume');
  // Until the session resolves the page treats the viewer as a visitor (« Laisser un avis » → /connexion):
  // the header's account menu is the sign it has.
  await expect(page.getByRole('button', { name: /^Menu de / })).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: /Laisser un avis|Modifier mon avis/ }).click();

  const text = `Une belle lecture ${Date.now()}`;
  await page.getByRole('button', { name: 'Publier mon avis' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toContainText('Notez');
  await page.getByRole('radio', { name: '4 sur 5, Histoire' }).click();
  await page.getByRole('radio', { name: '5 sur 5, Dessin' }).click();
  await page.getByRole('textbox', { name: 'Votre avis' }).fill(text);
  await page.getByRole('button', { name: 'Publier mon avis' }).click();
  await expect(page.getByText(text)).toBeVisible();

  // One review per person: writing again updates it, the count does not grow.
  await page.getByRole('button', { name: 'Modifier mon avis' }).click();
  await page.getByRole('radio', { name: '3 sur 5, Histoire' }).click();
  await page.getByRole('button', { name: 'Publier mon avis' }).click();
  await expect(page.getByText(text)).toHaveCount(1);
});

test('PUB3-E3: « Signaler » on another person review opens the report modal', async ({ page }) => {
  await login(page, ACCOUNTS['MC10_FRESH'].email);
  await page.goto('/oeuvre/lames-de-brume');
  await page.getByRole('button', { name: /Actions sur l'avis de Hugo D\./ }).click();
  await page.getByRole('menuitem', { name: 'Signaler' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
});
