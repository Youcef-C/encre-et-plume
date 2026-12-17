/**
 * CS-16 « Supprimer le projet »: a leader deletes by typing the exact title, the project leaves the
 * active list and shows under « Supprimés » with its purge date, with no restore (owner decision
 * 2026-12-15, « No restore for now »: the route is gone); a non-member's forged DELETE is refused, and so is
 * a leader's DELETE that does not carry the exact title (the server re-checks the dialog, owner 2026-12-17).
 * Real backend + seeded e2e DB; a fresh Manga per run (same wizard path as cs14).
 */
import { test, expect, type Page } from '@playwright/test';

const API = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const PASSWORD = 'password123';
const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com';

async function login(page: Page, email: string) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(email);
  await page.getByLabel(/mot de passe/i).fill(PASSWORD);
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

async function createManga(page: Page, title: string): Promise<string> {
  await page.goto('/creer');
  await page.getByRole('button', { name: /Continuer/ }).click();
  await page.getByLabel('Titre du projet').fill(title);
  await page.getByRole('button', { name: /Configurer plus tard/ }).click();
  await expect(page).toHaveURL(/\/projet\//, { timeout: 10_000 });
  return page.url().split('/projet/')[1];
}

test('CS16-E1: delete by typing the title, see it under Supprimés with its purge date, no restore', async ({ page }) => {
  await login(page, OWNER_EMAIL);
  const title = `Suppression ${Date.now()}`;
  const slug = await createManga(page, title);
  // A forged DELETE without the typed title (or with a wrong one) is a 400: nothing is deleted.
  expect((await page.request.delete(`${API}/projects/${slug}`)).status()).toBe(400);
  expect((await page.request.delete(`${API}/projects/${slug}`, { data: { title: title.toLowerCase() } })).status()).toBe(400);
  await page.goto(`/projet/${slug}?tab=infos`);
  await page.getByRole('button', { name: 'Supprimer le projet' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Supprimer le projet' });
  // Nothing online: the consequences from the server, and no readers acknowledgement to give.
  await expect(dialog).toContainText('Personne d’autre n’a accès au projet.');
  await expect(dialog).toContainText(/supprimé définitivement le \d+ \S+ \d{4}/);
  await expect(dialog.getByRole('checkbox')).toHaveCount(0);
  const confirm = page.getByRole('button', { name: 'Supprimer définitivement' });
  await expect(confirm).toBeDisabled();
  await page.getByLabel(/Tapez le titre exact/).fill(title);
  await confirm.click();
  await expect(page).toHaveURL(/\/projets/, { timeout: 10_000 });
  const deleted = page.getByRole('list', { name: 'Projets supprimés' });
  const row = deleted.locator('li').filter({ hasText: title });
  await expect(row).toBeVisible();
  await expect(row).toContainText(/Supprimé le .+, purge le /);
  await expect(row.getByRole('button')).toHaveCount(0);
  // The restore route is gone: a forged POST finds nothing.
  const res = await page.request.post(`${API}/projects/${slug}/restore`);
  expect(res.status()).toBe(404);
});

test('CS16-E2: a non-member cannot delete a real project (forged DELETE refused)', async ({ browser }) => {
  const ownerCtx = await browser.newContext() /* keeps the preset cookie consent, so no banner covers the page */;
  const owner = await ownerCtx.newPage();
  await login(owner, OWNER_EMAIL);
  const slug = await createManga(owner, `Suppression authz ${Date.now()}`);
  await ownerCtx.close();

  const strangerCtx = await browser.newContext() /* keeps the preset cookie consent, so no banner covers the page */;
  const stranger = await strangerCtx.newPage();
  await login(stranger, 'qa_e2e_cs13_stranger@test.com');
  const res = await stranger.request.delete(`${API}/projects/${slug}`);
  expect([403, 404]).toContain(res.status());
  await strangerCtx.close();
});
