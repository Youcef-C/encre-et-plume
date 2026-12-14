/**
 * CS-16 « Supprimer le projet »: a leader deletes by typing the exact title, the project leaves the
 * active list and shows under « Supprimés » with « Restaurer »; a non-member's forged DELETE is refused.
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

test('CS16-E1: delete by typing the title, see it under Supprimés, restore it', async ({ page }) => {
  await login(page, OWNER_EMAIL);
  const title = `Suppression ${Date.now()}`;
  const slug = await createManga(page, title);
  await page.goto(`/projet/${slug}?tab=infos`);
  await page.getByRole('button', { name: 'Supprimer le projet' }).click();
  const confirm = page.getByRole('button', { name: 'Supprimer définitivement' });
  await expect(confirm).toBeDisabled();
  await page.getByLabel(/Tapez le titre exact/).fill(title);
  await confirm.click();
  await expect(page).toHaveURL(/\/projets/, { timeout: 10_000 });
  const deleted = page.getByRole('list', { name: 'Projets supprimés' });
  await expect(deleted.getByText(title)).toBeVisible();
  await deleted.getByRole('button', { name: `Restaurer ${title}` }).click();
  await expect(deleted.getByText(title)).toHaveCount(0);
  await expect(page.getByText(title).first()).toBeVisible();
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
