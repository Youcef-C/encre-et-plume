/**
 * CS-14 « Statut » En cours / Terminé on the INFOS fiche. Real backend + seeded e2e DB; a fresh Manga
 * project per run (same wizard path as cs2-espace-projet). Split-test convention: this spec + smoke only.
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

test('CS14-E1: a Manga creator toggles En cours / Terminé, it autosaves and persists', async ({ page }) => {
  await login(page, OWNER_EMAIL);
  const slug = await createManga(page, `Statut ${Date.now()}`);
  await page.goto(`/projet/${slug}?tab=infos`);
  const statut = page.getByRole('combobox', { name: 'Statut' });
  await expect(statut).toContainText('En cours');
  await statut.click();
  await page.getByRole('option', { name: 'Terminé' }).click();
  await expect(page.getByText('Enregistré')).toBeVisible({ timeout: 10_000 });
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Statut' })).toContainText('Terminé');
});

test('CS14-E2: a non-member cannot change complete on a real project (403)', async ({ browser }) => {
  const ownerCtx = await browser.newContext() /* keeps the preset cookie consent, so no banner covers the page */;
  const owner = await ownerCtx.newPage();
  await login(owner, OWNER_EMAIL);
  const slug = await createManga(owner, `Statut authz ${Date.now()}`);
  await ownerCtx.close();

  const strangerCtx = await browser.newContext() /* keeps the preset cookie consent, so no banner covers the page */;
  const stranger = await strangerCtx.newPage();
  await login(stranger, 'qa_e2e_cs13_stranger@test.com');
  const res = await stranger.request.patch(`${API}/projects/${slug}`, { data: { complete: true } });
  // Private project: 404 (no existence leak); public: 403. Either way, never 2xx.
  expect([403, 404]).toContain(res.status());
  await strangerCtx.close();
});
