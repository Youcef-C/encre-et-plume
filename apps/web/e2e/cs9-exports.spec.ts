/**
 * CS-9 / Studio 5F « Exporter » — the menu in the Studio bar and the Publier header queues an export on the
 * `project-jobs` worker (started by playwright.config webServer) and downloads the signed file once ready.
 * A refusal (prêt-presse before every planche is validated, a chapter without scenario) reads in the menu.
 *
 * Real backend + seeded e2e DB: qa_e2e_cs12_owner@test.com / password123 (same fixture as cs3-fichiers).
 * Split-test convention: run this spec + the auth/nav smoke only.
 */
import { test, expect, type Page } from '@playwright/test';

const API = 'http://localhost:3001';

async function login(page: Page) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill('qa_e2e_cs12_owner@test.com');
  await page.getByLabel(/mot de passe/i).fill('password123');
  await page.getByRole('button', { name: /se connecter/i }).click();
  await expect(page).toHaveURL('/', { timeout: 10_000 });
}

async function createProject(page: Page, title: string): Promise<string> {
  await page.goto('/creer');
  await page.getByRole('button', { name: /Continuer/ }).click();
  await page.getByLabel('Titre du projet').fill(title);
  await page.getByRole('button', { name: /Configurer plus tard/ }).click();
  await expect(page).toHaveURL(/\/projet\//, { timeout: 10_000 });
  return page.url().split('/projet/')[1]!.split(/[?#]/)[0]!;
}

test.describe.serial('CS-9 « Exporter »', () => {
  let slug = '';

  test.beforeEach(async ({ page }) => {
    await login(page);
    if (!slug) slug = await createProject(page, `Export ${Date.now()}`);
  });

  test('the bar menu lists the redesign’s exports; « Sources complètes » downloads the project archive', async ({ page }) => {
    await page.goto(`/projet/${slug}`);
    await page.getByRole('banner').getByRole('button', { name: 'Exporter' }).click();
    const menu = page.getByRole('menu', { name: 'Exporter' });
    await expect(menu.getByRole('menuitem', { name: /Dossier éditeur/ })).toBeVisible();
    await expect(menu).not.toContainText('bientôt');
    const download = page.waitForEvent('download', { timeout: 60_000 });
    await menu.getByRole('menuitem', { name: /Sources complètes/ }).click();
    expect((await download).suggestedFilename()).toBe(`${slug}-sources.zip`);
  });

  test('« PDF prêt-presse » is refused while no planche is validated', async ({ page }) => {
    await page.goto(`/projet/${slug}`);
    await page.getByRole('banner').getByRole('button', { name: 'Exporter' }).click();
    const menu = page.getByRole('menu', { name: 'Exporter' });
    await menu.getByRole('menuitem', { name: /PDF prêt-presse/ }).click();
    await expect(menu.getByRole('alert')).toHaveText('L’export prêt-presse demande toutes les planches validées.');
  });

  test('Publier « Exporter ▾ »: a chapter without scenario says so; the dossier downloads', async ({ page }) => {
    const res = await page.request.post(`${API}/projects/${slug}/chapters`, { data: {} });
    expect(res.ok()).toBe(true);
    await page.goto(`/projet/${slug}/publier`);
    await page.getByRole('button', { name: /^Exporter/ }).last().click(); // the Publier header's, after the bar's
    const menu = page.getByRole('menu', { name: 'Exporter' });
    await menu.getByRole('menuitem', { name: /Scénario découpé en cases/ }).click();
    await expect(menu.getByRole('alert')).toHaveText(/pas encore de scénario/, { timeout: 30_000 });

    const download = page.waitForEvent('download', { timeout: 60_000 });
    await menu.getByRole('menuitem', { name: /Dossier éditeur/ }).click();
    expect((await download).suggestedFilename()).toBe(`${slug}-dossier-editeur.pdf`);
  });

  test('signed out: 401; signed in but not a member: the same 404 as an unknown project', async ({ playwright, browser }) => {
    const anon = await playwright.request.newContext();
    expect((await anon.post(`${API}/projects/${slug}/exports`, { data: { format: 'project-archive' } })).status()).toBe(401);
    await anon.dispose();

    const ctx = await browser.newContext({ storageState: undefined });
    const stranger = await ctx.newPage();
    await stranger.goto('/connexion');
    await stranger.getByLabel(/e-mail/i).fill('qa_e2e_cs13_stranger@test.com');
    await stranger.getByLabel(/mot de passe/i).fill('password123');
    await stranger.getByRole('button', { name: /se connecter/i }).click();
    await expect(stranger).toHaveURL('/', { timeout: 10_000 });
    const res = await stranger.request.post(`${API}/projects/${slug}/exports`, { data: { format: 'project-archive' } });
    expect(res.status()).toBe(404);
    const unknown = await stranger.request.post(`${API}/projects/no-such-project-${Date.now()}/exports`, { data: { format: 'project-archive' } });
    expect(unknown.status()).toBe(404);
    // A job id is a uuid at the boundary.
    expect((await stranger.request.get(`${API}/project-jobs/not-a-uuid`)).status()).toBe(400);
    await ctx.close();
  });
});
