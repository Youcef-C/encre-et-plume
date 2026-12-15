/**
 * CS-3 « Lien · URL » — the Studio 5A import modal's « Depuis un lien » field. The server fetch
 * (SSRF-guarded) cannot reach a test host from the e2e API (private ranges are refused on purpose), so
 * the POST /projects/:slug/assets/from-url call is intercepted: the spec checks the request the modal
 * sends (URL + the type's destination) and that a refusal stays in the modal.
 *
 * Seeded fixture: qa_e2e_cs12_owner@test.com / password123 (same as cs3-fichiers.spec.ts).
 * Split-test convention: run this spec + the auth/nav smoke only.
 */
import { test, expect, type Page } from '@playwright/test';

const OWNER_EMAIL = 'qa_e2e_cs12_owner@test.com';

async function login(page: Page) {
  await page.goto('/connexion');
  await page.getByLabel(/e-mail/i).fill(OWNER_EMAIL);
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

test.describe.serial('CS-3 « Depuis un lien »', () => {
  let slug = '';

  test.beforeEach(async ({ page }) => {
    await login(page);
    if (!slug) slug = await createProject(page, `Lien ${Date.now()}`);
    await page.goto(`/projet/${slug}?tab=fichiers`);
  });

  test('imports a link into the project, no upload', async ({ page }) => {
    let body: Record<string, unknown> | null = null;
    await page.route('**/projects/*/assets/from-url', async (route) => {
      body = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ id: 'a1', filename: 'decor.png', type: 'dessin', currentVersion: 1, size: 10, thumbnailUrl: null, previewable: true, linkedPages: [], updatedAt: new Date().toISOString() }) });
    });
    await page.getByRole('button', { name: '＋ Importer' }).click();
    const dialog = page.getByRole('dialog', { name: 'Importer des fichiers' });
    await dialog.getByRole('textbox', { name: 'Depuis un lien' }).fill('https://exemple.fr/decor.png');
    await dialog.getByRole('button', { name: 'Importer 1 fichier' }).click();
    await expect(dialog).toHaveCount(0, { timeout: 10_000 });
    expect(body).toMatchObject({ url: 'https://exemple.fr/decor.png', kind: 'ressource' });
  });

  test('a refused link keeps the modal open with the reason', async ({ page }) => {
    await page.route('**/projects/*/assets/from-url', (route) =>
      route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ statusCode: 400, message: 'Format non pris en charge' }) }),
    );
    await page.getByRole('button', { name: '＋ Importer' }).click();
    const dialog = page.getByRole('dialog', { name: 'Importer des fichiers' });
    await dialog.getByRole('textbox', { name: 'Depuis un lien' }).fill('https://exemple.fr/archive.zip');
    await dialog.getByRole('button', { name: 'Importer 1 fichier' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('Format non pris en charge');
    await expect(dialog.getByRole('textbox', { name: 'Depuis un lien' })).toHaveValue('https://exemple.fr/archive.zip');
  });
});
